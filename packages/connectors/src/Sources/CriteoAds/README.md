# Criteo Source

The **Criteo Source** allows you to transfer raw data from Criteo advertising services. Use this data for in-depth analysis and reporting.

## Available Endpoints

| Endpoint | Description |
| --- | --- |
| `statistics` | Campaign performance metrics (clicks, displays, cost, sales, ROAS, and more) broken down by advertiser, campaign, adset, ad, day, and optional dimensions such as device, OS, and channel. |
| `placements` | Performance metrics broken down by publisher placement and environment (Web, Android, iOS). |
| `placement_categories` | Performance metrics broken down by content category. |
| `transactions` | Transaction-level data with individual order details attributed to Criteo ads. |

### Breakdown dimensions of `statistics`

`Device`, `Os`, `Channel`, `Category`, `Coupon`, and `MarketingObjective` are optional
breakdowns. Criteo returns one row per value of every breakdown you select, and the
connector stores each of those rows: a selected breakdown becomes part of the row's
unique key, next to `CampaignId`, `AdvertiserId`, `AdsetId`, `AdId`, and `Day`. A
breakdown is identified by its ID field when you select it (for example `CategoryId`),
otherwise by its name field. A value Criteo leaves empty is stored as an empty string.

Changing the selected breakdowns of a Data Mart that already holds data changes the
unique key, and the rows loaded earlier are not converted:

- **Adding a breakdown.** Earlier rows have no value in the new key column, so the days
  you import again are added next to them and counted twice. Adding the ID field of a
  breakdown that is selected by its name (for example `CategoryId` next to `Category`),
  or removing it, changes the key in the same way.
- **Removing a breakdown.** Each row you import again matches all the earlier rows of
  its ad and day, one per breakdown value, and overwrites every one of them with the
  day's total. The metrics are multiplied by the number of values.

To change the breakdowns, load the new selection into a new Data Mart, or delete the
earlier rows of the period before you import it again.

> **Note:** Breakdown by publisher **domain** is not available in the Criteo `2026-07` API.
> For the closest equivalent, use the `placements` endpoint, which breaks performance down
> by individual placement.

## Getting Started

To begin, check out [**GETTING STARTED.md**](GETTING_STARTED.md) for step-by-step instructions.

## Table of Contents

- [**GETTING STARTED**](GETTING_STARTED.md) – quick and easy setup guide.
- [**README**](README.md) – general information about the source.
- [**CREDENTIALS**](CREDENTIALS.md) – detailed guides for each step of the data retrieval process.
- [**Q&A**](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) – troubleshooting common issues.

## Support & Feedback

- If you encounter an issue, please check the [**Q&A**](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) section first.
- To report a bug, open an [**issue**](https://github.com/OWOX/owox-data-marts/issues)
- Have an idea or want a new integration? Submit a [**feature request**](https://github.com/OWOX/owox-data-marts/discussions)

## Other Data Sources

Looking for other data sources? Check out our [full list of data sources](../../../../../README.md#data-sources).

## License

This source is part of the OWOX Data Marts project and is distributed under the [MIT license](../../../../../licenses/MIT.md).
