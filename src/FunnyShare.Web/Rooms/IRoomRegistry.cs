namespace FunnyShare.Web.Rooms;

/// <summary>Guarda quem está em cada sala. Uma conexão fica em uma sala por vez.</summary>
public interface IRoomRegistry
{
    /// <summary>
    /// Coloca o participante na sala e devolve quem já estava nela. Quem entra em uma sala
    /// vazia define a senha, que vale até a última pessoa sair.
    /// </summary>
    /// <param name="password">Vazia quando quem volta entrou por convite e só tem a chave.</param>
    /// <param name="key">Chave recebida em uma entrada anterior. Dispensa a senha.</param>
    JoinResult Join(string roomId, string password, Participant participant, string key = "");

    /// <summary>Coloca o participante na sala do convite, se ele ainda vale e há alguém nela.</summary>
    JoinResult JoinByInvite(string code, Participant participant);

    /// <summary>Cria um convite para a sala da conexão. Devolve nulo se ela não está em uma sala.</summary>
    /// <param name="cancelOthers">Invalida os convites anteriores da sala.</param>
    string? CreateInvite(string connectionId, bool cancelOthers);

    /// <summary>Tira a conexão da sala e devolve quem ficou.</summary>
    IReadOnlyList<Participant> Leave(string connectionId);

    string? FindRoom(string connectionId);

    Participant? Find(string connectionId);

    IReadOnlyList<Participant> OthersInRoom(string connectionId);

    bool AreInSameRoom(string connectionId, string otherConnectionId);
}
