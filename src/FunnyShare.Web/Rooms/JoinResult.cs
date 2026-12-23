namespace FunnyShare.Web.Rooms;

public enum JoinStatus
{
    Joined,
    WrongPassword,
    AlreadyInRoom,
}

/// <summary>Resultado de uma entrada. <c>Others</c> só vem preenchido quando a pessoa entrou.</summary>
public sealed record JoinResult(JoinStatus Status, IReadOnlyList<Participant> Others)
{
    public static JoinResult Refused(JoinStatus status) => new(status, []);
}
