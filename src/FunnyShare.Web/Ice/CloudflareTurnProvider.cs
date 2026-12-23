using System.Net.Http.Headers;

namespace FunnyShare.Web.Ice;

/// <summary>
/// Pede à Cloudflare credenciais temporárias de TURN, que retransmite a live quando a rede
/// (4G/5G, empresas) não deixa um navegador falar direto com o outro. A chave fica só no servidor.
/// </summary>
public sealed class CloudflareTurnProvider(
    HttpClient http,
    IConfiguration configuration,
    TimeProvider clock,
    ILogger<CloudflareTurnProvider> logger) : IIceServerProvider
{
    // A credencial vale 24 h e é trocada a cada hora: quem entra recebe pelo menos 23 h.
    private const int CredentialSeconds = 86_400;
    private static readonly TimeSpan ReuseFor = TimeSpan.FromHours(1);
    // Depois de uma falha, espera um pouco, para não atrasar toda entrada em sala.
    private static readonly TimeSpan RetryAfter = TimeSpan.FromSeconds(30);

    private readonly string? _keyId = configuration["TURN_KEY_ID"];
    private readonly string? _apiToken = configuration["TURN_KEY_API_TOKEN"];
    private readonly SemaphoreSlim _refreshing = new(1, 1);
    private IReadOnlyList<IceServer> _servers = [];
    private DateTimeOffset _refreshAt = DateTimeOffset.MinValue;

    public async Task<IReadOnlyList<IceServer>> GetAsync()
    {
        if (string.IsNullOrWhiteSpace(_keyId) || string.IsNullOrWhiteSpace(_apiToken))
            return [];

        await _refreshing.WaitAsync();
        try
        {
            if (clock.GetUtcNow() < _refreshAt)
                return _servers;

            try
            {
                _servers = await RequestAsync();
                _refreshAt = clock.GetUtcNow() + ReuseFor;
            }
            catch (Exception error) when (error is HttpRequestException or OperationCanceledException
                or System.Text.Json.JsonException)
            {
                logger.LogWarning(error, "Não foi possível obter credenciais TURN");
                _refreshAt = clock.GetUtcNow() + RetryAfter;
            }

            return _servers;
        }
        finally
        {
            _refreshing.Release();
        }
    }

    private async Task<IReadOnlyList<IceServer>> RequestAsync()
    {
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"https://rtc.live.cloudflare.com/v1/turn/keys/{Uri.EscapeDataString(_keyId!)}/credentials/generate-ice-servers");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiToken);
        request.Content = JsonContent.Create(new { ttl = CredentialSeconds });

        using var response = await http.SendAsync(request);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<Response>())?.IceServers ?? [];
    }

    private sealed record Response(IReadOnlyList<IceServer> IceServers);
}
