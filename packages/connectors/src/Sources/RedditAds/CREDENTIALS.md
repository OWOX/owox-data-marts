# How to obtain credentials for the Reddit Ads source

Use this guide to connect OWOX Data Marts to the Reddit Ads API.

You can connect in two ways:

1. [**OAuth**](#oauth): use this method when **Continue with Reddit** appears. You need no Reddit app of your own.
2. [**Manual credentials**](#manual-credentials): use this method when the button does not appear. You create a Reddit app and generate a refresh token.

> **Self-hosted deployments:** The **Continue with Reddit** button appears only when your server sets these environment variables:
>
> - `OAUTH_REDDIT_ADS_CLIENT_ID`
> - `OAUTH_REDDIT_ADS_CLIENT_SECRET`
> - `OAUTH_REDDIT_ADS_REDIRECT_URI`
> - `OAUTH_REDDIT_ADS_SCOPE` (optional, default `adsread`)
>
> Create the Reddit app for these variables as in [Step 1](#step-1-create-a-reddit-app), in Reddit Ads under **Developer Applications**. Set its redirect URI to `https://<your host>/oauth/reddit-ads/callback`. Use the same value in `OAUTH_REDDIT_ADS_REDIRECT_URI`. Without the variables, use the manual credentials.

**Before you start:** Use a Reddit account that can access the target ad account in [Reddit Ads](https://ads.reddit.com/).

## OAuth

1. Open the Credential form:
   - In a Data Mart: if no Credential fits yet, the **Credential** field already shows the sign-in button. Otherwise, open the field and click **+ Create new Credential**.
   - On the **Credentials** page: click **Add Credential** and choose **Reddit Ads** in **Provider**.
2. Click **Continue with Reddit**.
3. On the Reddit page, sign in and click **Allow**. By default, OWOX Data Marts asks for read access to your ad accounts (`adsread`).
4. The window closes. OWOX Data Marts saves the Credential. In a Data Mart, the new Credential is selected in the **Credential** field.
5. In the Data Mart's connector configuration, check that this Credential is selected and enter the **Account IDs**, as described in the [Getting Started guide](GETTING_STARTED.md#set-up-the-connector). The **Account IDs** field lists the ad accounts that this Credential can see.

With OAuth you skip Steps 1-3: you need no Reddit app and no refresh token request. You can skip **Step 4: Set the User-Agent Header**. The **User Agent** field has the default value `web:owox-data-marts:1.0`.

To enter your own values instead, click **Manually** under the button. The form then shows **App ID**, **Secret**, **Redirect URI**, **Refresh Token** and **Access Token**. **Back to OAuth** returns to the button.

## Manual credentials

Use this method when the button does not appear, or when you want to use your own Reddit app. If you already used **OAuth**, skip this section.

## Step 1: Create a Reddit App

1. Go to the [Reddit Ads page](https://ads.reddit.com/) and log in with your Reddit account.  
2. In the left-hand panel, select **Developer Applications**.

![Reddit Developer Applications](res/reddit_devapp.png)

1. Click **Create App** and fill in the form:  
   - **App Name**  
   - **Description**  
     Example:  
     _"This app will extract advertising metrics and store them in my data warehouse. The data will be processed via OWOX Data Marts to support daily marketing reporting and optimization efforts."_  
   - **About URL**: `https://docs.owox.com/packages/connectors/src/sources/reddit-ads/readme/`  
   - **Redirect URI**: `https://www.reddit.com/prefs/apps`  

2. Click **Create App**.  

![Reddit Create Application](res/reddit_add_app.png)

![Reddit New App](res/reddit_new_app.png)

After creating the app, you will see:  

- **App ID** (displayed just under the app name)  
- **Secret**  

![Reddit App ID and Secret](res/reddit_idsecret.png)

## Step 2: Generate the Authorization Code

Construct the authorization URL below (replace `YOUR_APP_ID` with your actual App ID and remove any extra spaces):  

```text
https://www.reddit.com/api/v1/authorize
?client_id=YOUR_APP_ID
&response_type=code
&state=xyz_123
&redirect_uri=https://www.reddit.com/prefs/apps
&duration=permanent
&scope=adsread
```

1. Open the URL in your browser and press **Enter**.  
2. When prompted, click **Allow** (ensure you are logged in with the Reddit account that owns the ad account).  

![Reddit App Request](res/reddit_allow.png)

You will then be redirected to a URL similar to:

```https://www.reddit.com/prefs/apps?solution=bbc1b48823f8bc04bbc1b48823f8bc04&js_challenge=1&token=54dba411ecc9fd270bca6277dc2a436162285b3fed6dc209303bbfab9aa42307&state=xyz_123&code=tPy-1pWJgMkzJrBmdFvIxWzS42girQ```

Copy the value of the `code` parameter — for example: ```tPy-1pWJgMkzJrBmdFvIxWzS42girQ```

![Reddit Copy Code](res/reddit_copycode.png)

## Step 3: Exchange Authorization Code for a Refresh Token

Next, exchange the authorization code for a **refresh token** using Postman or another tool (e.g., [ReqBin](https://reqbin.com/)).  

- **Endpoint:** `https://www.reddit.com/api/v1/access_token`  
- **Method:** `POST`  

**Request Parameters:**  

- `grant_type=authorization_code`  
- `code=YOUR_CODE` (the code obtained in Step 2)  
- `redirect_uri=https://www.reddit.com/prefs/apps`  

**Authentication:**

- **Auth Type:** Basic Auth  
- **Username:** Your App ID  
- **Password:** Your Secret  

![Reddit Post Request](res/reddit_postrequest.png)

![Reddit Authorization](res/reddit_authorization.png)

Click **Send**. The response will include the **refresh token**.  

![Reddit Refresh Token](res/reddit_refreshtoken.png)

**Example JSON response:**

```json
{
  "access_token": "1234567890abcdef",
  "token_type": "bearer",
  "expires_in": 3600,
  "scope": "adsread",
  "refresh_token": "abcdef1234567890"
}
```

## Step 4: Set the User-Agent Header

Reddit requires a properly formatted `User-Agent` header for all API requests. The **User Agent** field of the connector configuration has the default value `web:owox-data-marts:1.0`. A value that you type replaces the default.

To identify your requests to Reddit, use this format:

`web:owox-data-marts:1.0 (by /u/your_reddit_username)`

> Replace `your_reddit_username` with your actual Reddit username.

## ✅ You're Ready

You now have all required credentials:

- **App ID**
- **Secret**
- **Redirect URI**: `https://www.reddit.com/prefs/apps`  
- **Refresh Token**  

Save the App ID, Secret, Redirect URI and Refresh Token in a Credential (on the **Credentials** page, or in the **Credential** field of the Data Mart's connector configuration). If the Credential form shows **Continue with Reddit**, click **Manually** first. The User-Agent is not part of the Credential. Enter it in the **User Agent** field of the connector configuration. Then continue as described in the [Getting Started guide](GETTING_STARTED.md).  
