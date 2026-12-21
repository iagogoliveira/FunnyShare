FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/FunnyShare.Web/FunnyShare.Web.csproj src/FunnyShare.Web/
RUN dotnet restore src/FunnyShare.Web
COPY src/ src/
RUN dotnet publish src/FunnyShare.Web -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /app .
USER $APP_UID
ENTRYPOINT ["dotnet", "FunnyShare.Web.dll"]
