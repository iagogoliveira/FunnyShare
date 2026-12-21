namespace FunnyShare.Web.Rooms;

/// <summary>
/// Salas em memória. Registrado como singleton e acessado por várias conexões
/// ao mesmo tempo, por isso toda leitura e escrita passa pelo mesmo lock.
/// </summary>
public sealed class RoomRegistry : IRoomRegistry
{
    private readonly Lock _lock = new();
    private readonly Dictionary<string, Dictionary<string, Participant>> _rooms = [];
    private readonly Dictionary<string, string> _roomByConnection = [];

    public IReadOnlyList<Participant>? Join(string roomId, Participant participant)
    {
        lock (_lock)
        {
            if (!_roomByConnection.TryAdd(participant.Id, roomId))
                return null;

            if (!_rooms.TryGetValue(roomId, out var room))
                _rooms[roomId] = room = [];

            Participant[] others = [.. room.Values];
            room.Add(participant.Id, participant);
            return others;
        }
    }

    public IReadOnlyList<Participant> Leave(string connectionId)
    {
        lock (_lock)
        {
            if (!_roomByConnection.Remove(connectionId, out var roomId))
                return [];

            var room = _rooms[roomId];
            room.Remove(connectionId);
            if (room.Count == 0)
                _rooms.Remove(roomId);

            return [.. room.Values];
        }
    }

    public string? FindRoom(string connectionId)
    {
        lock (_lock)
            return _roomByConnection.GetValueOrDefault(connectionId);
    }

    public Participant? Find(string connectionId)
    {
        lock (_lock)
            return _roomByConnection.TryGetValue(connectionId, out var roomId)
                ? _rooms[roomId][connectionId]
                : null;
    }

    public IReadOnlyList<Participant> OthersInRoom(string connectionId)
    {
        lock (_lock)
            return _roomByConnection.TryGetValue(connectionId, out var roomId)
                ? [.. _rooms[roomId].Values.Where(p => p.Id != connectionId)]
                : [];
    }

    public bool AreInSameRoom(string connectionId, string otherConnectionId)
    {
        lock (_lock)
            return _roomByConnection.TryGetValue(connectionId, out var roomId)
                && _roomByConnection.TryGetValue(otherConnectionId, out var otherRoomId)
                && roomId == otherRoomId;
    }
}
