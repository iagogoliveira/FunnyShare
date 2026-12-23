namespace FunnyShare.Web.Rooms;

/// <summary>Normaliza o que chega do navegador antes de usar.</summary>
public static class RoomInput
{
    public const int MaxRoomLength = 64;
    public const int MaxNameLength = 40;
    public const int MaxPasswordLength = 64;
    public const int MaxSecretLength = 64;
    public const int MaxChatLength = 1000;
    public const string DefaultName = "Anônimo";

    public static string RoomId(string? value) => Clean(value, MaxRoomLength).ToLowerInvariant();

    public static string Name(string? value) =>
        Clean(value, MaxNameLength) is { Length: > 0 } name ? name : DefaultName;

    public static string Password(string? value) => Clean(value, MaxPasswordLength);

    /// <summary>Código de convite ou chave da sala.</summary>
    public static string Secret(string? value) => Clean(value, MaxSecretLength);

    public static string ChatText(string? value) => Clean(value, MaxChatLength);

    private static string Clean(string? value, int maxLength)
    {
        var text = value?.Trim() ?? "";
        return text.Length <= maxLength ? text : text[..maxLength].TrimEnd();
    }
}
