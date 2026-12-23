using System.Security.Cryptography;
using System.Text;

namespace FunnyShare.Web.Rooms;

/// <summary>
/// Salas em memória. Registrado como singleton e acessado por várias conexões
/// ao mesmo tempo, por isso toda leitura e escrita passa pelo mesmo lock.
/// </summary>
public sealed class RoomRegistry(TimeProvider clock) : IRoomRegistry
{
    public static readonly TimeSpan InviteLifetime = TimeSpan.FromHours(24);
    public const int MaxInvitesPerRoom = 20;

    // 22 caracteres dão cerca de 130 bits: não dá para adivinhar. Só letras e números,
    // para nenhum aplicativo de mensagem cortar o fim do link.
    private const int SecretLength = 22;
    private const string SecretAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

    private readonly Lock _lock = new();
    private readonly Dictionary<string, Room> _rooms = [];
    private readonly Dictionary<string, string> _roomByConnection = [];
    private readonly Dictionary<string, Invite> _invites = [];

    public JoinResult Join(string roomId, string password, Participant participant, string key = "")
    {
        var passwordHash = password.Length > 0 ? Hash(password) : null;
        var hasKey = key.Length == SecretLength;
        lock (_lock)
        {
            if (_roomByConnection.ContainsKey(participant.Id))
                return JoinResult.Refused(JoinStatus.AlreadyInRoom);

            if (!_rooms.TryGetValue(roomId, out var room))
            {
                if (passwordHash is null && !hasKey)
                    return JoinResult.Refused(JoinStatus.WrongPassword);

                // Recriar a sala com a mesma chave mantém válidos os convites e a volta dos outros.
                room = new Room(hasKey ? key : NewSecret());
            }
            else if (!(hasKey && Matches(Hash(room.Key), Hash(key))) && !Matches(room.PasswordHash, passwordHash))
            {
                return JoinResult.Refused(JoinStatus.WrongPassword);
            }

            // Se quem recriou a sala só tinha a chave, a senha volta com o primeiro que a conhece.
            room.PasswordHash ??= passwordHash;
            _rooms[roomId] = room;
            return Enter(roomId, room, participant);
        }
    }

    public JoinResult JoinByInvite(string code, Participant participant)
    {
        lock (_lock)
        {
            if (_roomByConnection.ContainsKey(participant.Id))
                return JoinResult.Refused(JoinStatus.AlreadyInRoom);

            return _invites.TryGetValue(code, out var invite)
                && invite.ExpiresAt > clock.GetUtcNow()
                && _rooms.TryGetValue(invite.RoomId, out var room)
                && room.Key == invite.RoomKey // outra sala pode ter sido aberta com o mesmo código
                    ? Enter(invite.RoomId, room, participant)
                    : JoinResult.Refused(JoinStatus.InvalidInvite);
        }
    }

    public string? CreateInvite(string connectionId, bool cancelOthers)
    {
        lock (_lock)
        {
            if (!_roomByConnection.TryGetValue(connectionId, out var roomId))
                return null;

            var now = clock.GetUtcNow();
            var key = _rooms[roomId].Key;
            foreach (var (expired, _) in _invites.Where(i => i.Value.ExpiresAt <= now).ToArray())
                _invites.Remove(expired);

            var previous = _invites.Where(i => i.Value.RoomKey == key).OrderBy(i => i.Value.ExpiresAt).ToArray();
            var excess = cancelOthers ? previous.Length : previous.Length - MaxInvitesPerRoom + 1;
            foreach (var (old, _) in previous.Take(excess))
                _invites.Remove(old);

            var code = NewSecret();
            _invites.Add(code, new Invite(roomId, key, now + InviteLifetime));
            return code;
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

    private JoinResult Enter(string roomId, Room room, Participant participant)
    {
        Participant[] others = [.. room.Members.Values];
        room.Members.Add(participant.Id, participant);
        _roomByConnection.Add(participant.Id, roomId);
        return new JoinResult(JoinStatus.Joined, others, new RoomAccess(roomId, room.Key));
    }

    private static string NewSecret() => RandomNumberGenerator.GetString(SecretAlphabet, SecretLength);

    private static byte[] Hash(string value) => SHA256.HashData(Encoding.UTF8.GetBytes(value));

    private static bool Matches(byte[]? expected, byte[]? actual) =>
        expected is not null && actual is not null && CryptographicOperations.FixedTimeEquals(expected, actual);

    private sealed class Room(string key)
    {
        public string Key { get; } = key;
        public byte[]? PasswordHash { get; set; }
        public Dictionary<string, Participant> Members { get; } = [];
    }

    private sealed record Invite(string RoomId, string RoomKey, DateTimeOffset ExpiresAt);
}
