namespace FunnyShare.Web.Rooms;

/// <summary>Guarda quem está em cada sala. Uma conexão fica em uma sala por vez.</summary>
public interface IRoomRegistry
{
    /// <summary>
    /// Coloca o participante na sala e devolve quem já estava nela. Quem entra em uma sala
    /// vazia define a senha, que vale até a última pessoa sair.
    /// </summary>
    JoinResult Join(string roomId, string password, Participant participant);

    /// <summary>Tira a conexão da sala e devolve quem ficou.</summary>
    IReadOnlyList<Participant> Leave(string connectionId);

    string? FindRoom(string connectionId);

    Participant? Find(string connectionId);

    IReadOnlyList<Participant> OthersInRoom(string connectionId);

    bool AreInSameRoom(string connectionId, string otherConnectionId);
}
