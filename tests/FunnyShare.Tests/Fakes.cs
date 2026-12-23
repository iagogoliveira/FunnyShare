using System.Security.Claims;
using FunnyShare.Web.Hubs;
using FunnyShare.Web.Ice;
using FunnyShare.Web.Rooms;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;

namespace FunnyShare.Tests;

internal sealed class FakeClock : TimeProvider
{
    private DateTimeOffset _now = DateTimeOffset.UnixEpoch;

    public void Advance(TimeSpan time) => _now += time;
    public override DateTimeOffset GetUtcNow() => _now;
    public override long TimestampFrequency => TimeSpan.TicksPerSecond;
    public override long GetTimestamp() => _now.Ticks;
}

internal sealed class FakeConnection(string id) : HubCallerContext
{
    public bool Aborted { get; private set; }

    public override string ConnectionId => id;
    public override string? UserIdentifier => null;
    public override ClaimsPrincipal? User => null;
    public override IDictionary<object, object?> Items { get; } = new Dictionary<object, object?>();
    public override IFeatureCollection Features { get; } = new FeatureCollection();
    public override CancellationToken ConnectionAborted => CancellationToken.None;
    public override void Abort() => Aborted = true;
}

internal sealed class NoTurn : IIceServerProvider
{
    public Task<IReadOnlyList<IceServer>> GetAsync() => Task.FromResult<IReadOnlyList<IceServer>>([]);
}

internal sealed record Delivery(string To, string Event, object? Content);

/// <summary>Registra o que o hub enviou e para quem.</summary>
internal sealed class FakeClients(string callerId, List<Delivery> deliveries) : IHubCallerClients<IRoomClient>
{
    public IRoomClient Caller => To([callerId]);
    public IRoomClient Client(string connectionId) => To([connectionId]);
    public IRoomClient Clients(IReadOnlyList<string> connectionIds) => To(connectionIds);

    public IRoomClient Others => throw new NotSupportedException();
    public IRoomClient All => throw new NotSupportedException();
    public IRoomClient OthersInGroup(string groupName) => throw new NotSupportedException();
    public IRoomClient AllExcept(IReadOnlyList<string> excluded) => throw new NotSupportedException();
    public IRoomClient Group(string groupName) => throw new NotSupportedException();
    public IRoomClient Groups(IReadOnlyList<string> groupNames) => throw new NotSupportedException();
    public IRoomClient GroupExcept(string groupName, IReadOnlyList<string> excluded) => throw new NotSupportedException();
    public IRoomClient User(string userId) => throw new NotSupportedException();
    public IRoomClient Users(IReadOnlyList<string> userIds) => throw new NotSupportedException();

    private Recorder To(IReadOnlyList<string> ids) => new(ids, deliveries);

    private sealed class Recorder(IReadOnlyList<string> ids, List<Delivery> deliveries) : IRoomClient
    {
        public Task Joined(string selfId, IReadOnlyList<Participant> peers, IReadOnlyList<IceServer> iceServers, RoomAccess access) => Add(nameof(Joined), peers);
        public Task JoinFailed(string reason) => Add(nameof(JoinFailed), reason);
        public Task PeerJoined(Participant peer) => Add(nameof(PeerJoined), peer);
        public Task PeerLeft(string peerId) => Add(nameof(PeerLeft), peerId);
        public Task Signal(Participant from, SignalMessage message) => Add(nameof(Signal), message);
        public Task Chat(Participant from, string text, long timestamp) => Add(nameof(Chat), text);

        private Task Add(string name, object? content)
        {
            deliveries.AddRange(ids.Select(id => new Delivery(id, name, content)));
            return Task.CompletedTask;
        }
    }
}
