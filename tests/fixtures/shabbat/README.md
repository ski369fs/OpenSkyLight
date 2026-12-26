# Shabbat provider comparison

Run `node scripts/compare-shabbat.mjs` from the repository root with installed development dependencies. It performs no network requests. To inspect manually obtained files, run `node scripts/compare-shabbat.mjs calendar.json weekly.html YYYY-MM-DD` with an annual Hebcal response including four days of padding on each side and a civil date **during** the observance. The first two inputs also support stdin via `-` for one file. The comparison reports signed minutes as KSYM minus Hebcal. An unresolved boundary returns a nonzero status.

[Hebcal.com](https://www.hebcal.com/home/developer-apis) calendar data is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [2026 request](https://www.hebcal.com/hebcal?v=1&cfg=json&maj=on&c=on&s=on&geo=geoname&geonameid=282926&ue=off&lg=s&start=2025-12-28&end=2027-01-04&i=on&b=22&m=33) was reduced to location, event range, categories, dates, titles and Yom Tov flags. The other dated Hebcal excerpts in the tests use the same settings and omit unrelated events. The extra holiday and malformed-response tests are synthetic.

The weekly table in `vayechi.html` is a sanitized excerpt of the [KSYM publication](https://ksym.org.il/en/zmanim) dated 25 December 2026. The live page changes weekly. The weekday holiday HTML tests are synthetic examples of supported headings, not verified live holiday templates.

The historical rows in `ksym-2026.json` are manual transcriptions of public entry date, entry clock, exit date, exit clock and observance label. They are diagnostic references only. No newsletter images or private calendar records are included.

- [Tzav](https://ksym.org.il/images/parashat%20tzav%202026.png)
- [Shavuot and Shabbat](https://ksym.org.il/images/Shavuot%20and%20parashat%20naso%202026%201.png)
- [Balak](https://ksym.org.il/images/parashat%20balak%202026.png)
- [Rosh Hashanah](https://ksym.org.il/images/rosh%20hashana%20a%202026.png)
- [Haazinu](https://ksym.org.il/images/parashat%20haazinu%20shabbat%20shuva%202026%20a.png)
- [Miketz](https://ksym.org.il/images/parashat%20mikets%202026.png)
- [Vayigash](https://ksym.org.il/images/parashat%20vayigash%202026.png)
- Vayechi uses the weekly publication above.

The eight samples do not establish a full-year calculation method. The seven-day publication window and configurable five-minute discrepancy review threshold are provisional validation rules. A warning does not alter a published time. Preserve the returned cache per interval across checks. An unresolved exit stays unselected even if an older accepted value remains in memory. No comparison result activates the dashboard.
