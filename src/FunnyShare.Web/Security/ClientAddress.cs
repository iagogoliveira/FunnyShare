namespace FunnyShare.Web.Security;

public static class ClientAddress
{
    public static string From(HttpContext? context) =>
        context?.Connection.RemoteIpAddress?.ToString() ?? "desconhecido";
}
