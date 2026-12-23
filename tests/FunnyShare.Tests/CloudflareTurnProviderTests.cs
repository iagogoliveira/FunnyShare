using System.Net;
using System.Text;
using FunnyShare.Web.Ice;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace FunnyShare.Tests;

public class CloudflareTurnProviderTests
{
    private const string Answer = """
        {"iceServers":[{"urls":["stun:stun.example:3478"]},
          {"urls":["turn:turn.example:3478?transport=udp"],"username":"u","credential":"c"}]}
        """;

    private readonly FakeClock _clock = new();
    private readonly FakeCloudflare _cloudflare = new();

    [Fact]
    public async Task Sem_chave_configurada_nao_chama_a_cloudflare()
    {
        Assert.Empty(await Create(null, null).GetAsync());
        Assert.Equal(0, _cloudflare.Calls);
    }

    [Fact]
    public async Task Reaproveita_a_credencial_por_uma_hora()
    {
        var turn = Create("id", "segredo");

        var servers = await turn.GetAsync();
        await turn.GetAsync();

        Assert.Equal("c", servers[1].Credential);
        Assert.Equal("Bearer segredo", _cloudflare.Authorization);
        Assert.Equal(1, _cloudflare.Calls);

        _clock.Advance(TimeSpan.FromHours(1));
        await turn.GetAsync();
        Assert.Equal(2, _cloudflare.Calls);
    }

    [Fact]
    public async Task Falha_nao_impede_a_entrada_e_e_tentada_de_novo_depois()
    {
        _cloudflare.Status = HttpStatusCode.InternalServerError;
        var turn = Create("id", "segredo");

        Assert.Empty(await turn.GetAsync());
        Assert.Empty(await turn.GetAsync());
        Assert.Equal(1, _cloudflare.Calls);

        _cloudflare.Status = HttpStatusCode.Created;
        _clock.Advance(TimeSpan.FromSeconds(30));
        Assert.Equal(2, (await turn.GetAsync()).Count);
    }

    private CloudflareTurnProvider Create(string? keyId, string? token) => new(
        new HttpClient(_cloudflare),
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["TURN_KEY_ID"] = keyId,
            ["TURN_KEY_API_TOKEN"] = token,
        }).Build(),
        _clock,
        NullLogger<CloudflareTurnProvider>.Instance);

    private sealed class FakeCloudflare : HttpMessageHandler
    {
        public HttpStatusCode Status { get; set; } = HttpStatusCode.Created;
        public int Calls { get; private set; }
        public string? Authorization { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            Authorization = request.Headers.Authorization?.ToString();
            return Task.FromResult(new HttpResponseMessage(Status)
            {
                Content = new StringContent(Answer, Encoding.UTF8, "application/json"),
            });
        }
    }
}
