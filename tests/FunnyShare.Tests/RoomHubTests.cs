using FunnyShare.Web.Hubs;
using FunnyShare.Web.Rooms;
using FunnyShare.Web.Security;
using Microsoft.Extensions.Logging.Abstractions;

namespace FunnyShare.Tests;

public class RoomHubTests
{
    private readonly RoomRegistry _rooms = new(new FakeClock());
    private readonly ConnectionLimiter _connections = new();
    private readonly PasswordAttemptLimiter _passwordAttempts = new();
    private readonly List<Delivery> _deliveries = [];

    [Fact]
    public async Task Join_apresenta_quem_chega_e_avisa_quem_ja_estava()
    {
        await Connect("ana").Join("Sala", "Ana", "segredo");
        _deliveries.Clear();

        await Connect("bia").Join("sala", "Bia", "segredo");

        Assert.Equal("bia:Joined, ana:PeerJoined", Sent());
        var peers = Assert.IsAssignableFrom<IReadOnlyList<Participant>>(_deliveries[0].Content);
        Assert.Equal(new Participant("ana", "Ana"), Assert.Single(peers));
    }

    [Fact]
    public async Task Join_em_outra_sala_avisa_a_sala_anterior()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await Connect("bia").Join("sala", "Bia", "segredo");
        _deliveries.Clear();

        await ana.Join("outra", "Ana", "segredo");

        Assert.Equal("bia:PeerLeft, ana:Joined", Sent());
    }

    [Fact]
    public async Task Join_repetido_na_mesma_sala_e_ignorado()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await ana.Join("sala", "Ana", "segredo");

        Assert.Equal("ana:Joined", Sent());
    }

    [Theory]
    [InlineData("errada", JoinFailure.WrongPassword)]
    [InlineData("SEGREDO", JoinFailure.WrongPassword)]
    [InlineData("  ", JoinFailure.MissingPassword)]
    [InlineData(null, JoinFailure.MissingPassword)]
    public async Task Join_sem_a_senha_certa_e_recusado_e_a_sala_nem_fica_sabendo(string? password, string reason)
    {
        await Connect("ana").Join("sala", "Ana", "segredo");
        _deliveries.Clear();

        var bia = Connect("bia");
        await bia.Join("sala", "Bia", password);
        await bia.Chat("oi");

        Assert.Equal(new Delivery("bia", "JoinFailed", reason), Assert.Single(_deliveries));
    }

    [Fact]
    public async Task Join_bloqueia_ate_a_senha_certa_depois_de_muitos_erros()
    {
        await Connect("ana").Join("sala", "Ana", "segredo");
        var bia = Connect("bia");
        for (var i = 0; i < PasswordAttemptLimiter.MaxFailuresPerMinute; i++)
            await bia.Join("sala", "Bia", $"errada-{i}");
        _deliveries.Clear();

        await bia.Join("sala", "Bia", "segredo");

        Assert.Equal(new Delivery("bia", "JoinFailed", JoinFailure.TooManyAttempts), Assert.Single(_deliveries));
    }

    [Fact]
    public async Task Convite_coloca_na_sala_e_avisa_quem_ja_estava()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        var code = await ana.CreateInvite(false);
        _deliveries.Clear();

        await Connect("bia").JoinByInvite(code, "Bia");

        Assert.Equal("bia:Joined, ana:PeerJoined", Sent());
    }

    [Theory]
    [InlineData("inventado")]
    [InlineData(null)]
    public async Task Convite_invalido_e_recusado(string? code)
    {
        await Connect("bia").JoinByInvite(code, "Bia");

        Assert.Equal(new Delivery("bia", "JoinFailed", JoinFailure.InvalidInvite), Assert.Single(_deliveries));
    }

    [Fact]
    public async Task Convites_em_excesso_tambem_derrubam_a_conexao()
    {
        var bia = Connect("bia");
        for (var i = 0; i < 31; i++)
            await bia.JoinByInvite("inventado", "Bia");

        Assert.True(((FakeConnection)bia.Context).Aborted);
    }

    [Fact]
    public async Task Rejoin_usa_a_chave_no_lugar_da_senha()
    {
        var key = _rooms.Join("sala", "segredo", new Participant("ana", "Ana")).Access!.Key;

        await Connect("bia").Rejoin("sala", "Bia", "", key);
        await Connect("caio").Rejoin("sala", "Caio", "", "errada");

        Assert.Equal("bia:Joined, ana:PeerJoined, caio:JoinFailed", Sent());
    }

    [Fact]
    public async Task Join_em_excesso_derruba_a_conexao()
    {
        var ana = Connect("ana");
        for (var i = 0; i < 31; i++)
            await ana.Join($"sala-{i}", "Ana", "segredo");

        Assert.True(((FakeConnection)ana.Context).Aborted);
    }

    [Theory]
    [InlineData("offer")]
    [InlineData("answer")]
    [InlineData("ice-candidate")]
    [InlineData("restart")]
    [InlineData("live")]
    [InlineData("watch")]
    public async Task Signal_chega_so_no_destinatario(string type)
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await Connect("bia").Join("sala", "Bia", "segredo");
        await Connect("caio").Join("sala", "Caio", "segredo");
        _deliveries.Clear();

        await ana.Signal("bia", new SignalMessage(type));

        Assert.Equal("bia:Signal", Sent());
    }

    [Fact]
    public async Task Signal_para_outra_sala_ou_de_tipo_desconhecido_e_descartado()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await Connect("bia").Join("sala", "Bia", "segredo");
        await Connect("caio").Join("outra", "Caio", "segredo");
        _deliveries.Clear();

        await ana.Signal("caio", new SignalMessage("offer"));
        await ana.Signal("bia", new SignalMessage("qualquer"));

        Assert.Empty(_deliveries);
    }

    [Fact]
    public async Task Chat_vai_para_os_outros_e_ignora_texto_vazio()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await Connect("bia").Join("sala", "Bia", "segredo");
        _deliveries.Clear();

        await ana.Chat("  oi  ");
        await ana.Chat("   ");

        Assert.Equal(new Delivery("bia", "Chat", "oi"), Assert.Single(_deliveries));
    }

    [Fact]
    public async Task Desconectar_avisa_a_sala()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana", "segredo");
        await Connect("bia").Join("sala", "Bia", "segredo");
        _deliveries.Clear();

        await ana.OnDisconnectedAsync(null);

        Assert.Equal(new Delivery("bia", "PeerLeft", "ana"), Assert.Single(_deliveries));
    }

    private RoomHub Connect(string id) =>
        new(_rooms, _connections, _passwordAttempts, new NoTurn(), new FakeClock(), NullLogger<RoomHub>.Instance)
        {
            Context = new FakeConnection(id),
            Clients = new FakeClients(id, _deliveries),
        };

    private string Sent() => string.Join(", ", _deliveries.Select(d => $"{d.To}:{d.Event}"));
}
