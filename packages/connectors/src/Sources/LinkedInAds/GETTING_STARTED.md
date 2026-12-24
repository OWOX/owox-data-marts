# How to Import Data from the Linkedin Ads Source

Before proceeding, please make sure that:

- You have chosen an authentication method in [CREDENTIALS](CREDENTIALS): sign in with LinkedIn (OAuth), or create a **refresh token** and securely save your **Client ID** and **Primary Client Secret**.  
- You have [set up **OWOX Data Marts**](https://docs.owox.com/docs/getting-started/quick-start/) and created at least one storage in the **Storages** section.  

![LinkedIn Ads Storage](res/linkedin_ads_storage.png)

## Create the Data Mart

- Click **New Data Mart**.
- Enter a title and select the Storage.
- Click **Create Data Mart**.

![LinkedIn Ads New Data Mart](res/linkedin_ads_newdatamart.png)

## Set Up the Connector

1. Select **Connector** as the input source type.
2. Click **Set up connector** and choose **LinkedIn Ads**.  
3. Fill in the required fields:
    - **Credential** – select a LinkedIn Ads Credential. To create one, click **Continue with LinkedIn** and allow access (OAuth): the field shows the button itself if no Credential fits yet, otherwise open the field and click **+ Create new Credential** first. To use your own LinkedIn app, click **Manually** and enter your Client ID, Primary Client Secret and Refresh Token (see the [CREDENTIALS](CREDENTIALS) tutorial). If there is no sign-in button, the form shows these fields at once.
    - **Account URNs** – after you select the Credential, the field lists the ad accounts that this Credential can see. Pick one or more accounts. The list shows account numbers: the connector adds the prefix `urn:li:sponsoredAccount:`. To use an account that is not in the list, type it and choose `Use "<text>"`. You can also find the value in your [LinkedIn Campaign Manager](https://www.linkedin.com/campaignmanager/).
    - Leave the other fields as default and proceed to the next step.

![LinkedIn Ads Input Source](res/linkedin_ads_connector.png)

![LinkedIn Ads Fill Data](res/linkedin_ads_fill_data.png)

![LinkedIn Account URN](res/linkedin_account.png)

## Configure Data Import

1. Choose one of the available **endpoints**.  
2. Select the required **fields**.  
3. Specify the **dataset** where the data will be stored (or leave the default).  
4. Click **Save**, then **Publish & Run Data Mart**. Publishing starts the first import automatically.

![LinkedIn Ads Publish Data Mart](res/linkedin_ads_publish.png)

## Run the Data Mart

**Publish & Run Data Mart** already started the first import. To import data again, you have two options:  

Option 1: Import Current Day's Data

Choose **Manual run → Incremental load** to load data for the **current day**.

![Linkedin Ads Import New Data](res/linkedin_ads_incremental.png)

![Linkedin Ads Incremental Load](res/linkedin_ads_currentday.png)

> ℹ️ If you click **Incremental load** again after a successful initial load,  
> the connector will import: **Current day's data**, plus **Additional days**, based on the value in the **Reimport Lookback Window** field.

![LinkedIn Ads Reimport](res/linkedin_ads_reimportwindow.png)

Option 2: Manual Backfill for Specific Date Range

Choose **Backfill (custom period)** to load historical data.  

1. Select the **Start Date** and **End Date**.
2. Click the **Run** button.

![LinkedIn Ads Backfill](res/linkedin_ads_daterange.png)

The process is complete when the **Run history** tab shows the message:  
**"Success"**  

![LinkedIn Ads Success](res/linkedin_ads_successrun.png)

## FAQ

### How do I see spend by country, region, or county?

Choose one of these endpoints:

- **Ad Analytics by Country** – table `linkedin_ads_ad_analytics_by_country`
- **Ad Analytics by Region** – table `linkedin_ads_ad_analytics_by_region`
- **Ad Analytics by County** – table `linkedin_ads_ad_analytics_by_county`

Each row holds one campaign's metrics for one location on one day. The location comes as a LinkedIn URN (for example `urn:li:geo:103644278`) and as its English name (for example `United States`). The `campaign` column holds the campaign URN; its number is the `id` in the **Campaigns** endpoint.

LinkedIn reports one location level at a time, so country, region, and county are separate endpoints and separate tables.

What to expect from these endpoints:

- **More API requests than Ad Analytics.** LinkedIn breaks location down only for one campaign at a time. For every day, the connector first reads which campaigns ran, then asks for each of those campaigns separately. LinkedIn returns up to 18 metrics per request, so every further 18 selected metrics add one more request per campaign.
- **Clicks and spend by location are incomplete.** LinkedIn treats location as a member demographic and describes such metrics as approximate. Impressions by location can add up to nearly all of the campaign's impressions in **Ad Analytics**, while clicks and spend by location add up to only part of the campaign's. Spend by location can be well below the campaign's spend, even for a campaign that runs in a single country, and a campaign spread over many locations can show no clicks or spend at all. To protect member privacy, LinkedIn also drops a location with fewer than 3 events, returns at most the top 100 locations for each ad on each day, and returns location data only for ads that reached enough members. Rows LinkedIn returns without a location or a date are not imported, and the run says how many.
- **Data can be 24–48 hours late.** The default **Reimport Lookback Window** of 2 days re-imports those days on the next run.
- **Two years of history.** LinkedIn keeps location breakdowns for two years. Choose a start date within the last two years.
- **Some metrics are missing.** LinkedIn does not break down `approximateMemberReach`, `audiencePenetration`, `conversionValueInLocalCurrency`, or the carousel card metrics by location, so these endpoints do not offer them.

To estimate spend by location, split each campaign's daily spend from **Ad Analytics** by each location's share of that campaign's impressions. The estimate is only as good as the impressions by location, so first check that they add up to nearly all of the campaign's impressions in **Ad Analytics**.

In **Ad Analytics**, `pivotValues` holds the creative, campaign, campaign group, and account URNs in that order, so the campaign URN is its second value. It is stored as text: a JSON array, or a comma-separated list in AWS Redshift. For example, in BigQuery:

```sql
WITH by_country AS (
  SELECT dateRangeStart, campaign, countryName, impressions
  FROM `your_dataset.linkedin_ads_ad_analytics_by_country`
),
campaign_spend AS (
  SELECT dateRangeStart, JSON_VALUE(pivotValues, '$[1]') AS campaign,
         SUM(costInUsd) AS costInUsd
  FROM `your_dataset.linkedin_ads_ad_analytics`
  GROUP BY dateRangeStart, campaign
)
SELECT c.dateRangeStart, c.campaign, c.countryName, c.impressions,
       s.costInUsd * SAFE_DIVIDE(c.impressions,
         SUM(c.impressions) OVER (PARTITION BY c.dateRangeStart, c.campaign)) AS estimatedCostInUsd
FROM by_country AS c
JOIN campaign_spend AS s USING (dateRangeStart, campaign)
```

The query leaves out a campaign's day that only one of the two tables has, so import both endpoints for the same days. On a day when the campaign's locations have no impressions, the estimate stays empty, because there is nothing to split the spend by.

Location names:

- If LinkedIn returns no name for a location, its name column stays empty, and the run finishes with a **Warning** status that lists those locations.
- If LinkedIn does not allow the name lookup for your app, the run imports the metrics and the location URNs, leaves every name empty, and finishes with a **Warning** status.
- If LinkedIn rejects the lookup for some locations, only those names stay empty, and the **Warning** lists them.
- If the name lookup fails for a while (for example LinkedIn is overloaded), the affected days are not imported and the run fails, so the next run imports them again with their names.

### How do I see metrics by company, job title, or other member demographics?

Choose one of these endpoints:

- **Ad Analytics by Company** – table `linkedin_ads_ad_analytics_by_company`
- **Ad Analytics by Job Title** – table `linkedin_ads_ad_analytics_by_job_title`
- **Ad Analytics by Seniority** – table `linkedin_ads_ad_analytics_by_seniority`
- **Ad Analytics by Job Function** – table `linkedin_ads_ad_analytics_by_job_function`
- **Ad Analytics by Industry** – table `linkedin_ads_ad_analytics_by_industry`
- **Ad Analytics by Company Size** – table `linkedin_ads_ad_analytics_by_company_size`

Each row holds one campaign's metrics for one value on one day. The value comes as a LinkedIn URN (for example `urn:li:organization:1035`) and as its English name (for example `Microsoft`). The `campaign` column holds the campaign URN.

What to expect from these endpoints:

- **One breakdown at a time.** LinkedIn gives one member breakdown per request. You cannot get company by job title, or the roles inside a company.
- **Rows link to the campaign.** They do not link to the creative.
- **Limited and approximate data.** LinkedIn returns at most the top 100 values for each creative for each day. It returns no values for an ad that reached too few members. It drops a value with fewer than 3 events. Its metrics are approximate.
- **Lower sums.** The sum over days can be lower than Campaign Manager shows for the same period. Companies with little daily delivery can be missing.
- **Extra companies.** The results by company can include companies that the campaign did not target.
- **Data can be 24–48 hours late.** The **Reimport Lookback Window** controls how many recent days each run imports again.
- **Rows from an earlier import can stay.** If a value leaves LinkedIn's top 100 between two imports of a day, its row from the first import stays. The sums for that day can then mix early and final metrics.
- **Two years of history.** LinkedIn keeps this data for two years. Choose a start date within the last two years.
- **Company size is a band.** LinkedIn returns a band such as `SIZE_201_TO_500`. The name column repeats the band.
- **More API requests than Ad Analytics.** The connector asks for each campaign separately, as for locations. The answers are larger, and new values need more name requests.

The missing metrics and the name behavior are the same as for locations. See [How do I see spend by country, region, or county?](#how-do-i-see-spend-by-country-region-or-county).

### Why does my Ad Analytics run finish with a Warning status?

LinkedIn's `adAnalytics` endpoint does not support pagination and caps each response at **15,000 rows**. To avoid silently losing data on long date ranges, the connector fetches analytics **one day at a time**. A single day can still exceed the limit, for example an account with more than 15,000 active creatives. The run then finishes with a **Warning** status and lists the affected days in the log. Data for those days may be incomplete.

## Access Your Data

Once the run is complete, the data will be written to the dataset you specified earlier.

![LinkedIn Ads Import Success](res/linkedin_ads_bq.png)

If you encounter any issues:

1. Check the Run history for specific error messages
2. Please [visit Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) first
3. If you want to report a bug, please [open an issue](https://github.com/OWOX/owox-data-marts/issues)
4. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions) to ask questions or propose improvements
