using FunnyShare.Web.Ice;
using FunnyShare.Web.Rooms;
using FunnyShare.Web.Security;
using Microsoft.AspNetCore.SignalR;

namespace FunnyShare.Web.Hubs;

/// <summary>
/// Apresenta os participantes de uma sala e repassa a sinalização do WebRTC.
/// Áudio e vídeo não passam por aqui: vão direto de um navegador ao outro.
/// </summary>
public sealed class RoomHub(
    IRoomRegistry rooms,
    ConnectionLimiter connections,
    PasswordAttemptLimiter passwordAttempts,
    IIceServerProvider iceServers,
    TimeProvider clock,
    ILogger<RoomHub> logger) : Hub<IRoomClient>
{
    private const int MaxJoinsPerConnection = 30;
    private const string JoinCountKey = "joinCount";
    private const string AddressKey = "address";

    public override async Task OnConnectedAsync()
    {
        var address = ClientAddress.From(Context.GetHttpContext());
        if (!connections.TryAcquire(address))
        {
            logger.LogWarning("Conexão {ConnectionId} recusada: limite por IP atingido", Context.ConnectionId);
            Context.Abort();
            return;
        }

        Context.Items[AddressKey] = address;
        await base.OnConnectedAsync();
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        await LeaveCurrentRoomAsync();

        if (Context.Items.TryGetValue(AddressKey, out var address))
            connections.Release((string)address!);

        await base.OnDisconnectedAsync(exception);
    }

    public async Task Join(string? room, string? name, string? password)
    {
        var joinCount = Context.Items.TryGetValue(JoinCountKey, out var count) ? (int)count! + 1 : 1;
        Context.Items[JoinCountKey] = joinCount;
        if (joinCount > MaxJoinsPerConnection)
        {
            logger.LogWarning("Conexão {ConnectionId} encerrada: excesso de entradas em salas", Context.ConnectionId);
            Context.Abort();
            return;
        }

        var roomId = RoomInput.RoomId(room);
        if (roomId.Length == 0 || rooms.FindRoom(Context.ConnectionId) == roomId)
            return;

        var secret = RoomInput.Password(password);
        if (secret.Length == 0)
        {
            await Clients.Caller.JoinFailed(JoinFailure.MissingPassword);
            return;
        }

        // Bloqueia antes de conferir: senão, daria para descobrir a senha mesmo acima do limite.
        var address = Context.Items.TryGetValue(AddressKey, out var known) ? (string)known! : "";
        if (passwordAttempts.IsBlocked(address))
        {
            await Clients.Caller.JoinFailed(JoinFailure.TooManyAttempts);
            return;
        }

        // Busca antes de entrar: depois de entrar, a apresentação à sala não pode esperar.
        var ice = await iceServers.GetAsync();

        await LeaveCurrentRoomAsync();

        var self = new Participant(Context.ConnectionId, RoomInput.Name(name));
        var (status, others) = rooms.Join(roomId, secret, self);
        if (status == JoinStatus.WrongPassword)
        {
            passwordAttempts.RegisterFailure(address);
            logger.LogWarning("Conexão {ConnectionId} recusada: senha da sala incorreta", self.Id);
            await Clients.Caller.JoinFailed(JoinFailure.WrongPassword);
            return;
        }

        if (status != JoinStatus.Joined)
            return;

        // O código e a senha da sala dão acesso a ela, então não vão para o log.
        logger.LogInformation(
            "Conexão {ConnectionId} entrou em uma sala com {OtherCount} pessoa(s)", self.Id, others.Count);

        await Clients.Caller.Joined(self.Id, others, ice);
        await Clients.Clients(Ids(others)).PeerJoined(self);
    }

    public Task Signal(string targetId, SignalMessage message)
    {
        if (!message.HasKnownType || !rooms.AreInSameRoom(Context.ConnectionId, targetId))
            return Task.CompletedTask;

        var self = rooms.Find(Context.ConnectionId);
        return self is null ? Task.CompletedTask : Clients.Client(targetId).Signal(self, message);
    }

    public Task Chat(string? text)
    {
        var self = rooms.Find(Context.ConnectionId);
        var content = RoomInput.ChatText(text);
        if (self is null || content.Length == 0)
            return Task.CompletedTask;

        return Clients
            .Clients(Ids(rooms.OthersInRoom(self.Id)))
            .Chat(self, content, clock.GetUtcNow().ToUnixTimeMilliseconds());
    }

    private Task LeaveCurrentRoomAsync()
    {
        var remaining = rooms.Leave(Context.ConnectionId);
        return remaining.Count == 0
            ? Task.CompletedTask
            : Clients.Clients(Ids(remaining)).PeerLeft(Context.ConnectionId);
    }

    private static string[] Ids(IEnumerable<Participant> participants) => [.. participants.Select(p => p.Id)];
}
