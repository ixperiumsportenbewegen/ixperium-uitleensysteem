# iXperium uitleenproef

Deze map bevat de aangepaste catalogus, een lokale uitleenproef en de voorbereiding
voor de gedeelde Supabase-omgeving. De elf bestaande Smart Mirror-producten staan
in één Excel-bestand. iPads en een Lenovo-tablet zijn als afzonderlijke apparaten
opgenomen; apps kunnen met een passend apparaat worden aangevraagd.

## Invullen van de inventaris

Gebruik het bestaande Excel-bestand in Drive. De nieuwe versie staat op hetzelfde
adres; de originele Smart Mirror-template blijft in de Drive-versiegeschiedenis
beschikbaar. De elf goedgekeurde catalogusafbeeldingen staan in de opgegeven
afgeschermde afbeeldingsmap. Bewerk het bestand als `.xlsx`; maak er geen Google
Sheet van.

De opgegeven plekken zijn de [bronmap](https://drive.google.com/drive/folders/1DHpC_AF7e7jLOpv-GGt1a0cHyFjZdZIl),
het [huidige Excel-bestand](https://docs.google.com/spreadsheets/d/1RfVKZIxS5OblaJlpiviTTbtRLQi_fqhS/edit)
en de [afbeeldingsmap](https://drive.google.com/drive/folders/1Sg7gOg5E-v6M7cJMZD6DroJjxo_fuDAm).
Het bestand is op 7 oktober 2026 bijgewerkt met de vaste product-ID's en de
werkbladen voor exemplaren, tabletgeschiktheid, software en appkoppelingen.
De acht opgegeven Quest 3-brillen en de MFT Challenge Disc staan erin. Zeven
Quest 3-brillen zijn inzetbaar; nummer 08 is buiten gebruik. De vier iPads en
Lenovo Tablet 1 staan voorlopig op `concept`.

1. **Producten:** behoud de vaste `ix-...`-ID's. Werk tekst, categorie, afbeelding,
   tabletregel en cataloguszichtbaarheid bij. `beschikbaar` is alleen een
   cataloguslabel. Zet `inventaris_gecontroleerd` pas op `ja` na controle.
2. **Exemplaren:** voeg voor elk fysiek uitleenbaar exemplaar één rij toe met een
   blijvend uniek nummer, product-ID, eventuele assetcode, status en controledatum.
   Een set die als geheel wordt uitgeleend is één exemplaar. Vul hier geen
   `DEMO-`-nummers in. Verwijder bestaande rijen later niet: gebruik `afgevoerd`.
3. **Tabletgeschiktheid:** leg voor elke genummerde tablet vast voor welke
   producten app en licentie gecontroleerd zijn, inclusief eventuele einddatum.
4. **Software:** voeg één rij toe per app die zelfstandig kan worden aangevraagd
   of die voor een materiaal nodig is. `apparaat_product_id` bepaalt welk type
   apparaat automatisch wordt mee gereserveerd. `vereist_bij_product_id` koppelt
   een app aan materiaal, zoals de ICAROS Cloud-app aan de ICAROS Cloud.
5. **Apparaatsoftware:** voeg per apparaat en app één rij toe. HoloMoves staat
   op Quest 3-nummers 01 en 02; Meta Horizon+ abonnement op 01 t/m 04. De
   ICAROS Cloud-app staat volgens opgave op iPad 1 t/m 4. Noteer andere apps
   op elk passend apparaat waarop ze staan. Zet `licentie_actief` pas op `ja`
   na controle en vul dan `gecontroleerd_op` in. Verlopen of onbekende licenties
   tellen niet als beschikbaar.
6. **Te controleren:** de oorspronkelijke ongeldige regel `ix-mft-01` →
   `ix-ipad` is hier bewaard. Deze koppeling moet met het juiste iPad-nummer en
   materiaal worden ingevuld voordat zij meetelt.
7. **Invulhulp:** gebruik de uitleg en keuzelijsten in het bestand. Producten
   zonder gecontroleerde inventaris blijven **‘Beschikbaarheid nog niet bekend’**.

De aantallen op **Producten** worden uit **Exemplaren** berekend. Namen en gegevens
van leners horen nooit in Excel of Google Drive.

## Lokale proef bekijken

Installeer Python en de enige extra bibliotheek met
`python -m pip install -r requirements.txt`. Start daarna in deze map:

```powershell
python server.py
```

Open `http://127.0.0.1:8765/` voor de catalogus en
`http://127.0.0.1:8765/beheer` voor medewerkers. De server leest bij het starten
automatisch de lokale Excel-kopie. In `/beheer` staat de laatste synchronisatie,
de fouten per werkblad en rij, de echte exemplaren en een tijdelijke blokkade.
Een foutieve Excel-versie vervangt de vorige geldige versie niet.

Het lokale testpostvak verstuurt **geen echte e-mail**. De normale app publiceert
geen verzonnen exemplaren als voorraad.

## Supabase en Google Drive

De Supabase-projectreferentie is `dtbpviuiallboyvxfwry`. Het schema staat in
`supabase/schema.sql`. De functies `sync-catalog` en `public-catalog` zijn
gepubliceerd. Een taak controleert elke twee minuten of een Drive-versie minstens
twee controles lang gelijk is. De taak doet niets zolang de geheimen ontbreken.

Voor activering zijn nodig:

- De doorgegeven bronmap, Excel en afbeeldingsmap staan als vaste Drive-ID's in de
  synchronisatiefunctie. Het huidige bestand is als `.xlsx` en als direct kind
  van de bronmap gecontroleerd.
- Een Google service account met **alleen leestoegang** tot de gedeelde map.
- In de Supabase Edge Function Secrets:
  `GOOGLE_SERVICE_ACCOUNT_JSON` en `CATALOG_SYNC_SECRET`. De Drive-ID's kunnen
  desgewenst via `GOOGLE_SOURCE_FOLDER_ID`, `GOOGLE_WORKBOOK_FILE_ID` en
  `GOOGLE_IMAGE_FOLDER_ID` worden aangepast.
- In Supabase Vault een geheim met de naam `catalog_sync_secret`, met precies
  dezelfde waarde als `CATALOG_SYNC_SECRET`.

Bewaar deze geheime waarden niet in dit project of in het Excel-bestand. Na
activering verschijnt een geldige versie in Supabase; een fout staat in
`catalog_sync_runs`. Producten en voorraad worden alleen samen gepubliceerd.
De publieke catalogus-URL is
`https://dtbpviuiallboyvxfwry.supabase.co/functions/v1/public-catalog`.
Die geeft uitsluitend goedgekeurde openbare productvelden terug.
De huidige Supabase-synchronisatie verwerkt de nieuwe tabbladen `Software` en
`Apparaatsoftware` nog niet. De automatische apparaatkeuze is al onderdeel van
de lokale proef; voor een gedeelde proef moet de Supabase-koppeling worden
uitgebreid en opnieuw gecontroleerd.

Het SQL-schema heeft ook tabellen voor aanvragen, genummerde reserveringen,
uitgiftes en retouren. `supabase/loan_allocator.sql` verwerkt een bevestigde
aanvraag in één databasehandeling en voorkomt dubbele boekingen, ook bij een
verplichte tablet.
**De getoonde uitleenproef bewaart aanvragen voorlopig nog lokaal.** Voor een
gedeelde proef met echte leners zijn een openbare HTTPS-host, e-mailbezorging,
medewerkeradressen en de koppeling van de uitleen-API met Supabase nodig. Zet
de lokale app niet als echte uitleendienst open voordat deze stappen klaar zijn.

## Smart Mirror

De bestaande catalogus in `../smart-mirror-catalogus/dist/` heeft een koppeling
met de openbare Supabase-catalogus. Zolang daar nog geen geldige versie staat,
blijft de ingebouwde productlijst zichtbaar. Exemplaarnummers en lenergegevens
komen niet op de spiegel. De reserverings-QR kan pas naar de nieuwe uitleenapp
verwijzen zodra die een openbaar HTTPS-adres heeft; tot die tijd blijft de huidige
mailroute werken. Test de catalogus en QR daarna op de fysieke Smart Mirror.

## Controle

```powershell
python -m unittest discover -s tests -v
```

De tests gebruiken een tijdelijke database. Ze controleren onder meer de
Excel-import, verplichte tablets, een andere periode en twee gelijktijdige
aanvragen voor het laatste exemplaar.
