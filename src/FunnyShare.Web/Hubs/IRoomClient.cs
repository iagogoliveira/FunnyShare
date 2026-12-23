using FunnyShare.Web.Ice;
using FunnyShare.Web.Rooms;

namespace FunnyShare.Web.Hubs;

/// <summary>Motivos de recusa que o navegador traduz em mensagem.</summary>
public static class JoinFailure
{
    public const string MissingPassword = "missing-password";
    public const string WrongPassword = "wrong-password";
    public const string TooManyAttempts = "too-many-attempts";
    public const string InvalidInvite = "invalid-invite";
}

/// <summary>Métodos que o servidor chama no navegador.</summary>
public interface IRoomClient
{
    Task Joined(
        string selfId, IReadOnlyList<Participant> peers, IReadOnlyList<IceServer> iceServers, RoomAccess access);

    /// <param name="reason">Um dos valores de <see cref="JoinFailure"/>.</param>
    Task JoinFailed(string reason);

    Task PeerJoined(Participant peer);

    Task PeerLeft(string peerId);

    Task Signal(Participant from, SignalMessage message);

    Task Chat(Participant from, string text, long timestamp);
}
