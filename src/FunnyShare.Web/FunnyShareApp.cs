using System.Threading.RateLimiting;
using FunnyShare.Web.Hubs;
using FunnyShare.Web.Ice;
using FunnyShare.Web.Rooms;
using FunnyShare.Web.Security;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.SignalR;

namespace FunnyShare.Web;

/// <summary>Monta a aplicação. Fica fora do Program.cs para os testes subirem o servidor real.</summary>
public static class FunnyShareApp
{
    public const string HubPath = "/hubs/room";
    private const int MaxHttpRequestsPerMinute = 300;
    private const long MaxHubMessageBytes = 1024 * 1024;

    public static WebApplication Create(string[] args, Action<WebApplicationBuilder>? configure = null)
    {
        var builder = WebApplication.CreateBuilder(args);

        // O Render informa a porta pela variável PORT.
        if (Environment.GetEnvironmentVariable("PORT") is { Length: > 0 } port)
            builder.WebHost.UseUrls($"http://0.0.0.0:{port}");

        builder.WebHost.ConfigureKestrel(kestrel => kestrel.AddServerHeader = false);

        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddSingleton<IRoomRegistry, RoomRegistry>();
        builder.Services.AddSingleton<ConnectionLimiter>();
        builder.Services.AddSingleton<PasswordAttemptLimiter>();
        builder.Services.AddSingleton<MessageRateFilter>();
        // Único na aplicação, para reaproveitar a credencial. O tempo curto evita prender a entrada na sala.
        builder.Services.AddSingleton<IIceServerProvider>(services =>
            ActivatorUtilities.CreateInstance<CloudflareTurnProvider>(services, new HttpClient(
                new SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(10) })
            {
                Timeout = TimeSpan.FromSeconds(3),
            }));

        builder.Services.AddSignalR(options =>
        {
            options.MaximumReceiveMessageSize = MaxHubMessageBytes;
            options.AddFilter<MessageRateFilter>();
        });

        // Atrás do proxy do Render, o IP real é o primeiro do X-Forwarded-For.
        // Sem um proxy confiável na frente, esse cabeçalho pode ser forjado.
        builder.Services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            options.ForwardLimit = null;
            options.KnownIPNetworks.Clear();
            options.KnownProxies.Clear();
        });

        builder.Services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
                RateLimitPartition.GetFixedWindowLimiter(
                    ClientAddress.From(context),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = MaxHttpRequestsPerMinute,
                        Window = TimeSpan.FromMinutes(1),
                    }));
        });

        configure?.Invoke(builder);

        var app = builder.Build();

        app.UseForwardedHeaders();
        app.UseMiddleware<SecurityHeadersMiddleware>();
        app.UseRateLimiter();
        app.UseWhen(
            context => context.Request.Path.StartsWithSegments(HubPath),
            hub => hub.UseMiddleware<SameOriginMiddleware>());

        app.UseDefaultFiles();
        // Página, scripts e estilos são revalidados em todo acesso: depois de uma
        // publicação, um F5 já traz a versão nova. Se nada mudou, o navegador recebe
        // só um 304 vazio. Imagens podem ficar guardadas por um dia.
        app.UseStaticFiles(new StaticFileOptions
        {
            OnPrepareResponse = context =>
            {
                var extension = Path.GetExtension(context.File.Name);
                context.Context.Response.Headers.CacheControl =
                    extension is ".png" or ".ico" ? "public, max-age=86400" : "no-cache";
            },
        });

        app.MapHub<RoomHub>(HubPath, options => options.Transports = HttpTransportType.WebSockets);
        app.MapGet("/healthz", () => Results.Ok(new { status = "ok" }));

        return app;
    }
}
