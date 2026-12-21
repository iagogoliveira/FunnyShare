namespace FunnyShare.Web.Rooms;

/// <summary>Guarda quem está em cada sala. Uma conexão fica em uma sala por vez.</summary>
public interface IRoomRegistry
{
    /// <summary>Coloca o participante na sala e devolve quem já estava nela.</summary>
    /// <returns><c>null</c> se a conexão já está em alguma sala.</returns>
    IReadOnlyList<Participant>? Join(string roomId, Participant participant);

    /// <summary>Tira a conexão da sala e devolve quem ficou.</summary>
    IReadOnlyList<Participant> Leave(string connectionId);

    string? FindRoom(string connectionId);

    Participant? Find(string connectionId);

    IReadOnlyList<Participant> OthersInRoom(string connectionId);

    bool AreInSameRoom(string connectionId, string otherConnectionId);
}
