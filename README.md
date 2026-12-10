# Online Quest 3-proef

De catalogus en `/beheer` draaien op Vercel. Supabase is de enige bron voor actuele voorraad en boekingen. De gevalideerde Excel-kopie is eenmalig geïmporteerd; een volgende versie vraagt een bewuste nieuwe import. De Smart Mirror-QR blijft voorlopig op de bestaande route.

## Afmaken van de veilige verbinding

Project: `ixperium-uitleen-proef` in het Vercel-team `i-xperium-sport-en-bewegen`.

In **Settings → Environment Variables** staan `SUPABASE_URL`, `GMAIL_USER`, `SESSION_SECRET`, `APP_ORIGIN` en de twee onderstaande geheime waarden voor **Production** en **Preview**:

- `SUPABASE_SERVICE_ROLE_KEY`: een Supabase **secret key** (`sb_secret_...`) of de legacy `service_role` key van project `dtbpviuiallboyvxfwry`. Gebruik nooit een publishable of anon key. Deze waarde blijft uitsluitend in Vercel.
- `GMAIL_APP_PASSWORD`: het appwachtwoord van `ixperium.sportenbewegen@gmail.com`, met tweestapsverificatie aan. Plak dit niet in code, Excel of een chat.

Na het toevoegen van de waarden is een nieuwe productie-deployment gemaakt. Vercel Authentication staat alleen voor **Preview** aan; de productiepagina is volgens de projectinstelling publiek bereikbaar. Aanvragen vereisen een HAN-e-mailadres en een klik op de e-maillink; `/beheer` vereist een code op het gedeelde Gmail-adres.

## Proefroute

1. Open `/`, kies Meta Quest 3 en controleer de weekstrook. Er moeten zeven vrije brillen zijn voor een lege periode. Bril `ix-quest3-08` telt niet mee.
2. Vraag met een adres op `@han.nl` of `@student.han.nl` één bril aan. Voor de klik op de bevestigingsmail blijft de voorraad gelijk.
3. Klik de e-maillink. De aanvraag gaat naar `pending` en de voorraad daalt voor overlappende perioden.
4. Open `/beheer`, ontvang een code op het gedeelde Gmail-adres, en keur goed of wijs af. Afwijzen maakt de bril weer vrij.
5. Test de persoonlijke statuslink, annuleren, een verlopen verificatielink en opnieuw verzenden van mislukte e-mail onder **Voorraad**.

Voor de databaseproef is een transactie met drie aanvragen (6 + 1 + 1 brillen) gedraaid en teruggerold. Alleen de eerste twee bevestigingen kregen voorraad; de derde werd `unavailable`. Afwijzen maakte de bril weer vrij. Een echte online testaanvraag liet de weekstrook van 7 naar 6 dalen; na annuleren stond zij weer op 7. Er zijn geen actieve testboekingen achtergebleven.

## Bestanden

- `api/`: online routes; alleen de server gebruikt de Supabase-sleutel.
- `lib/`: database-, validatie- en SMTP-functies.
- `public/`: catalogus, aanvraag- en beheerschermen.
- `../supabase/pilot_actions.sql`, `pilot_create_request.sql`: extra databasefuncties voor de proef.
- `../supabase/build_pilot_import.py`: reproduceerbare, gevalideerde Excel-import; voer een latere import pas uit nadat de nieuwe inventaris is gecontroleerd.
