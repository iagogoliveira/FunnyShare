namespace FunnyShare.Web.Rooms;

public enum JoinStatus
{
    Joined,
    WrongPassword,
    InvalidInvite,
    AlreadyInRoom,
}

/// <summary>Resultado de uma entrada. Os outros campos só vêm preenchidos quando a pessoa entrou.</summary>
public sealed record JoinResult(JoinStatus Status, IReadOnlyList<Participant> Others, RoomAccess? Access = null)
{
    public static JoinResult Refused(JoinStatus status) => new(status, []);
}
