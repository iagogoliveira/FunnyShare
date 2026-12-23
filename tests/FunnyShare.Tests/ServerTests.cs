using System.Net;
using FunnyShare.Web;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;

namespace FunnyShare.Tests;

/// <summary>Sobe o servidor real em uma porta livre.</summary>
public sealed class ServerTests : IAsyncLifetime
{
    private readonly WebApplication _app = FunnyShareApp.Create(["--contentRoot", AppContext.BaseDirectory],
        builder => builder.WebHost.UseUrls("http://127.0.0.1:0"));

    private readonly HttpClient _http = new();

    public async Task InitializeAsync()
    {
        await _app.StartAsync();
        _http.BaseAddress = new Uri(_app.Urls.First());
    }

    public async Task DisposeAsync()
    {
        _http.Dispose();
        await _app.DisposeAsync();
    }

    [Fact]
    public async Task Respostas_levam_os_cabecalhos_de_seguranca()
    {
        using var response = await _http.GetAsync("/healthz");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("frame-ancestors 'none'", response.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal("DENY", response.Headers.GetValues("X-Frame-Options").Single());
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        // sem isto o navegador nem pergunta se pode abrir o microfone e a câmera
        Assert.Equal("microphone=(self), camera=(self), geolocation=()",
            response.Headers.GetValues("Permissions-Policy").Single());
        Assert.False(response.Headers.Contains("Server"));
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/client.js")]
    [InlineData("/style.css")]
    public async Task Pagina_e_scripts_sao_revalidados_a_cada_acesso(string path)
    {
        using var response = await _http.GetAsync(path);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoCache);
    }

    [Fact]
    public async Task Hub_so_aceita_a_propria_origem()
    {
        Assert.Equal(HttpStatusCode.Forbidden, await NegotiateAsync(null));
        Assert.Equal(HttpStatusCode.Forbidden, await NegotiateAsync("https://site-de-terceiros.example"));
        Assert.Equal(HttpStatusCode.OK, await NegotiateAsync(_http.BaseAddress!.GetLeftPart(UriPartial.Authority)));
    }

    [Fact]
    public async Task Excesso_de_requisicoes_recebe_429()
    {
        HttpStatusCode last = HttpStatusCode.OK;
        for (var i = 0; i < 301; i++)
        {
            using var response = await _http.GetAsync("/healthz");
            last = response.StatusCode;
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, last);
    }

    private async Task<HttpStatusCode> NegotiateAsync(string? origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, FunnyShareApp.HubPath + "/negotiate?negotiateVersion=1");
        if (origin is not null)
            request.Headers.Add("Origin", origin);
        using var response = await _http.SendAsync(request);
        return response.StatusCode;
    }
}
