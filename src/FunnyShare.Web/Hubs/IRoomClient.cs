using FunnyShare.Web.Rooms;

namespace FunnyShare.Web.Hubs;

/// <summary>Métodos que o servidor chama no navegador.</summary>
public interface IRoomClient
{
    Task Joined(string selfId, IReadOnlyList<Participant> peers);

    Task PeerJoined(Participant peer);

    Task PeerLeft(string peerId);

    Task Signal(Participant from, SignalMessage message);

    Task Chat(Participant from, string text, long timestamp);
}
