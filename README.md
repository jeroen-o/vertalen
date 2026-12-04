# Adviesrapport vertalen (NL → EN)

**Live:** https://jeroen-o.github.io/vertalen/

Upload een Nederlands hypotheekadviesrapport (PDF) en download direct een Engelse versie met dezelfde opmaak. Gemaakt voor Blinqx-adviesrapporten, inclusief bijlagen (renteblad, hypotheekvoorwaarden).

- **100% lokaal**: de PDF wordt in de browser verwerkt, er gaat niets naar een server of API.
- **Opmaak blijft behouden**: alleen de tekst wordt vervangen; bedragen, data en namen blijven ongewijzigd.
- **Vertaalgeheugen**: vaste zinnen en labels uit het rapport zijn vooraf vertaald (`src/tm.js`). Zinnen die niet herkend worden, verschijnen in een controlelijst waar je zelf een vertaling invult (of via "Kopieer als prompt" laat vertalen en als JSON importeert).
- Optionele vermelding op pagina 1 dat de Nederlandse versie juridisch leidend is.

## Werking

1. pdf.js leest de tekst + posities en rendert elke pagina (voor achtergrond- en tekstkleur).
2. Tekst wordt gegroepeerd tot alinea's/tabelcellen en vertaald via het vertaalgeheugen; namen, bedragen en data worden als variabelen behandeld.
3. pdf-lib legt over elk vertaald blok een vlak in de achtergrondkleur en zet de Engelse tekst erop.

## Ontwikkelen

```bash
npm install
python3 src/build.py   # bouwt index.html (alles inline, geen externe bestanden)
```

Bronbestanden: `src/template.html` (UI), `src/app.js` (flow), `src/core.js` (segmentatie + vertaler), `src/tm.js` (vertaalgeheugen en regels).
