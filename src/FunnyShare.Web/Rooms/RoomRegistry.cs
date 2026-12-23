using System.Security.Cryptography;
using System.Text;

namespace FunnyShare.Web.Rooms;

/// <summary>
/// Salas em memória. Registrado como singleton e acessado por várias conexões
/// ao mesmo tempo, por isso toda leitura e escrita passa pelo mesmo lock.
/// </summary>
public sealed class RoomRegistry : IRoomRegistry
{
    private readonly Lock _lock = new();
    private readonly Dictionary<string, Room> _rooms = [];
    private readonly Dictionary<string, string> _roomByConnection = [];

    public JoinResult Join(string roomId, string password, Participant participant)
    {
        var passwordHash = SHA256.HashData(Encoding.UTF8.GetBytes(password));
        lock (_lock)
        {
            if (_roomByConnection.ContainsKey(participant.Id))
                return JoinResult.Refused(JoinStatus.AlreadyInRoom);

            if (!_rooms.TryGetValue(roomId, out var room))
                _rooms[roomId] = room = new Room(passwordHash, []);
            else if (!CryptographicOperations.FixedTimeEquals(room.PasswordHash, passwordHash))
                return JoinResult.Refused(JoinStatus.WrongPassword);

            Participant[] others = [.. room.Members.Values];
            room.Members.Add(participant.Id, participant);
            _roomByConnection.Add(participant.Id, roomId);
            return new JoinResult(JoinStatus.Joined, others);
        }
    }

    public IReadOnlyList<Participant> Leave(string connectionId)
    {
        lock (_lock)
        {
            if (!_roomByConnection.Remove(connectionId, out var roomId))
                return [];

            var room = _rooms[roomId].Members;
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
                ? _rooms[roomId].Members[connectionId]
                : null;
    }

    public IReadOnlyList<Participant> OthersInRoom(string connectionId)
    {
        lock (_lock)
            return _roomByConnection.TryGetValue(connectionId, out var roomId)
                ? [.. _rooms[roomId].Members.Values.Where(p => p.Id != connectionId)]
                : [];
    }

    public bool AreInSameRoom(string connectionId, string otherConnectionId)
    {
        lock (_lock)
            return _roomByConnection.TryGetValue(connectionId, out var roomId)
                && _roomByConnection.TryGetValue(otherConnectionId, out var otherRoomId)
                && roomId == otherRoomId;
    }

    private sealed record Room(byte[] PasswordHash, Dictionary<string, Participant> Members);
}
