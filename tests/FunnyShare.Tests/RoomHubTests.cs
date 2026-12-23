using FunnyShare.Web.Hubs;
using FunnyShare.Web.Rooms;
using FunnyShare.Web.Security;
using Microsoft.Extensions.Logging.Abstractions;

namespace FunnyShare.Tests;

public class RoomHubTests
{
    private readonly RoomRegistry _rooms = new();
    private readonly ConnectionLimiter _connections = new();
    private readonly List<Delivery> _deliveries = [];

    [Fact]
    public async Task Join_apresenta_quem_chega_e_avisa_quem_ja_estava()
    {
        await Connect("ana").Join("Sala", "Ana");
        _deliveries.Clear();

        await Connect("bia").Join("sala", "Bia");

        Assert.Equal("bia:Joined, ana:PeerJoined", Sent());
        var peers = Assert.IsAssignableFrom<IReadOnlyList<Participant>>(_deliveries[0].Content);
        Assert.Equal(new Participant("ana", "Ana"), Assert.Single(peers));
    }

    [Fact]
    public async Task Join_em_outra_sala_avisa_a_sala_anterior()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana");
        await Connect("bia").Join("sala", "Bia");
        _deliveries.Clear();

        await ana.Join("outra", "Ana");

        Assert.Equal("bia:PeerLeft, ana:Joined", Sent());
    }

    [Fact]
    public async Task Join_repetido_na_mesma_sala_e_ignorado()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana");
        await ana.Join("sala", "Ana");

        Assert.Equal("ana:Joined", Sent());
    }

    [Fact]
    public async Task Join_em_excesso_derruba_a_conexao()
    {
        var ana = Connect("ana");
        for (var i = 0; i < 31; i++)
            await ana.Join($"sala-{i}", "Ana");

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
        await ana.Join("sala", "Ana");
        await Connect("bia").Join("sala", "Bia");
        await Connect("caio").Join("sala", "Caio");
        _deliveries.Clear();

        await ana.Signal("bia", new SignalMessage(type));

        Assert.Equal("bia:Signal", Sent());
    }

    [Fact]
    public async Task Signal_para_outra_sala_ou_de_tipo_desconhecido_e_descartado()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana");
        await Connect("bia").Join("sala", "Bia");
        await Connect("caio").Join("outra", "Caio");
        _deliveries.Clear();

        await ana.Signal("caio", new SignalMessage("offer"));
        await ana.Signal("bia", new SignalMessage("qualquer"));

        Assert.Empty(_deliveries);
    }

    [Fact]
    public async Task Chat_vai_para_os_outros_e_ignora_texto_vazio()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana");
        await Connect("bia").Join("sala", "Bia");
        _deliveries.Clear();

        await ana.Chat("  oi  ");
        await ana.Chat("   ");

        Assert.Equal(new Delivery("bia", "Chat", "oi"), Assert.Single(_deliveries));
    }

    [Fact]
    public async Task Desconectar_avisa_a_sala()
    {
        var ana = Connect("ana");
        await ana.Join("sala", "Ana");
        await Connect("bia").Join("sala", "Bia");
        _deliveries.Clear();

        await ana.OnDisconnectedAsync(null);

        Assert.Equal(new Delivery("bia", "PeerLeft", "ana"), Assert.Single(_deliveries));
    }

    private RoomHub Connect(string id) =>
        new(_rooms, _connections, new FakeClock(), NullLogger<RoomHub>.Instance)
        {
            Context = new FakeConnection(id),
            Clients = new FakeClients(id, _deliveries),
        };

    private string Sent() => string.Join(", ", _deliveries.Select(d => $"{d.To}:{d.Event}"));
}
