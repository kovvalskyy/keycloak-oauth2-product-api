# API produktów z Keycloak i OAuth 2.0

[English](README.md)

Aplikacja do zarządzania produktami, w której Keycloak obsługuje tożsamość, a API egzekwuje uprawnienia. Projekt pokazuje trzy sposoby korzystania z tego samego API: z przeglądarki, po stronie serwera i w komunikacji między usługami.

![Widok administratora z przyciskami dodawania, edycji i usuwania produktów](docs/screenshots/admin-view.png)

## Kontekst i wkład

Projekt uczelniany z bezpieczeństwa aplikacji. Wkład autora obejmował konfigurację realmu Keycloak i klientów OAuth, weryfikację tokenów i ról w API produktów oraz integrację klientów SPA, SSR i B2B.

## Co robi aplikacja

- Użytkownik z rolą `user` przegląda produkty i statystyki. Rola `admin` umożliwia dodatkowo dodawanie, edycję i usuwanie produktów.
- Frontend Vue używa przepływu Authorization Code z PKCE. Klient SSR używa Authorization Code, a klient B2B używa Client Credentials.
- API weryfikuje podpis JWT przez JWKS Keycloak, sprawdza wystawcę, odbiorcę tokenu (`aud: products-api`) i role, a także buforuje statystyki w Redisie.

## Technologie

- **Keycloak, OAuth 2.0 i OpenID Connect** obsługują logowanie i wydają tokeny.
- **Node.js i Express** obsługują API, klienta SSR i klienta B2B.
- **Vue i Nginx** obsługują interfejs SPA. Nginx przekazuje też żądania `/api/` do backendu.
- **PostgreSQL i Redis** przechowują odpowiednio produkty i buforowane statystyki. **Docker Compose** uruchamia cały zestaw.

## Uruchomienie lokalne

Potrzebujesz Dockera z Docker Compose i przeglądarki z dostępem do CDN, z którego SPA ładuje Vue.

W PowerShellu, w katalogu projektu, uruchom:

```powershell
Copy-Item .env.example .env
Copy-Item secrets/db_user.txt.example secrets/db_user.txt
Copy-Item secrets/db_password.txt.example secrets/db_password.txt
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Jeśli zmieniasz nazwę użytkownika lub hasło do bazy, zapisz każdy plik sekretu jako pojedynczą linię w UTF-8 bez BOM z zakończeniem LF. Użyj `localhost` oraz domyślnych portów SPA, Keycloak i SSR. Są powiązane z adresami przekierowań, dozwolonymi źródłami żądań z przeglądarki oraz ustawieniami OAuth w SPA, realmie i backendzie.

| Usługa | Adres domyślny |
| --- | --- |
| SPA | [http://localhost:8090](http://localhost:8090/) |
| Keycloak | [http://localhost:8082](http://localhost:8082/) |
| Klient SSR | [http://localhost:3001](http://localhost:3001/) |
| Klient B2B | [http://localhost:3002/run](http://localhost:3002/run) |
| Stan API i zależności | [http://localhost:8090/health](http://localhost:8090/health) |

Porty usług demonstracyjnych na hoście są dostępne pod adresem `127.0.0.1`. Backend, PostgreSQL i Redis korzystają z wewnętrznych sieci Compose. Przed pierwszym logowaniem poczekaj, aż Keycloak zakończy import realmu `project`. Jeśli uruchamiasz zaktualizowaną wersję po wcześniejszym imporcie, odtwórz kontener Keycloak poleceniem `docker compose up -d --force-recreate keycloak`, a potem zaloguj się ponownie. Kontener demonstracyjny przechowuje konfigurację realmu lokalnie. Odtworzenie go wczyta dołączony plik i zresetuje zmiany wprowadzone w panelu Keycloak.

## Scenariusz demo

1. Zaloguj się do SPA jako `user / user`. Sprawdź listę i statystyki. Dodawanie i edycja produktów są dostępne dla administratora.
2. Otwórz SPA w osobnej sesji prywatnej i zaloguj się jako `admin / admin`. Dodaj, edytuj i usuń produkt testowy. Oddzielna sesja zapobiega ponownemu użyciu sesji Keycloak pierwszego użytkownika.
3. Otwórz klienta SSR i zaloguj się przez Keycloak. Strona powinna wyświetlić produkty i statystyki pobrane przez serwer.
4. Otwórz `/run` klienta B2B. W odpowiedzi powinny być pola `token_payload`, `items` i `stats`.
5. Sprawdź stan zależności i odpowiedź chronionego API przy braku tokenu.

```powershell
curl.exe -s http://localhost:8090/health
curl.exe -i http://localhost:8090/api/items
```

`/health` powinno zwrócić stan `ok` dla PostgreSQL i Redis. Chronione API powinno odpowiedzieć kodem `401`. Po zalogowaniu możesz też sprawdzić w narzędziach przeglądarki nagłówek `X-Cache` dla `/api/stats`. Wartość `HIT` oznacza, że odpowiedź została pobrana z Redis.

Gdy Redis jest niedostępny, `/health` zwraca `503`. Produkty nadal można odczytywać i zapisywać, a statystyki są obliczane z PostgreSQL i zwracane z nagłówkiem `X-Cache: BYPASS`. Jeśli nie uda się unieważnić bufora po zapisie, API pomija go na czas wygaśnięcia wpisu (10 sekund).

![Widok użytkownika z listą i statystykami produktów oraz nieaktywnym przyciskiem dodawania](docs/screenshots/user-view.png)

## Testy

Uruchom testy Playwright z katalogu głównego repozytorium. Potrzebujesz Node.js i Docker Compose. Porty `8090` i `8082` muszą być wolne, ponieważ są częścią konfiguracji demonstracyjnego OAuth.

```powershell
npm.cmd ci
npm.cmd exec -- playwright install chromium
npm.cmd test
```

Testy uruchamiają osobny zestaw Compose z kontami demonstracyjnymi i tymczasową bazą. Sprawdzają dostęp bez logowania oraz role użytkownika i administratora. Weryfikują też zapis produktów, statystyki przy niedostępnym Redis i powrót `/health` do poprawnego stanu po przywróceniu Redis.

## Dodatkowa konfiguracja

Konta demonstracyjne i sekrety klientów są przeznaczone do uruchomienia lokalnego. Przed publicznym wdrożeniem skonfiguruj własne konta, sekrety i adresy usług.

Aby włączyć opcjonalny Adminer, uruchom `docker compose --profile debug up -d adminer` i otwórz [http://localhost:8091](http://localhost:8091/).

Polecenie `docker compose down` zachowuje wolumen PostgreSQL. Możesz to sprawdzić, dodając produkt, zatrzymując zestaw i uruchamiając go ponownie poleceniem `docker compose up -d`.
