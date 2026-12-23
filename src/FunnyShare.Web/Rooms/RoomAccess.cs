namespace FunnyShare.Web.Rooms;

/// <summary>
/// O que o navegador guarda para voltar à sala depois de uma queda, mesmo que o servidor
/// tenha reiniciado. A chave dispensa a senha, que quem entrou por convite não conhece.
/// </summary>
public sealed record RoomAccess(string RoomId, string Key);
