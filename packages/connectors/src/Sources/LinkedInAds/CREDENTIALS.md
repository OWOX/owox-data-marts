# How to obtain the Refresh Token for Linkedin Ads Source

Use this guide to connect OWOX Data Marts to the LinkedIn Ads API.

You can connect in two ways:

1. [**OAuth**](#oauth): use this method when **Continue with LinkedIn** appears. You need no LinkedIn app.
2. [**Refresh Token**](#refresh-token): use this method for manual setup. You create a LinkedIn app, request access to the API, and generate a refresh token.

> **Self-hosted deployments:** The **Continue with LinkedIn** button appears only when your server has LinkedIn Ads OAuth configured. If it is not available, use the **Refresh Token** method.

**Before you start:** Use a LinkedIn account that can access the target ad account in [LinkedIn Campaign Manager](https://www.linkedin.com/campaignmanager/).

## OAuth

1. Open the Credential form:
   - In a Data Mart: if no Credential fits yet, the **Credential** field already shows the sign-in button. Otherwise, open the field and click **+ Create new Credential**.
   - On the **Credentials** page: click **Add Credential** and choose **LinkedIn Ads** in **Provider**.
2. Click **Continue with LinkedIn**.
3. In the LinkedIn window, sign in and click **Allow**. OWOX Data Marts asks for read access to your ad accounts and their reporting (`r_ads`, `r_ads_reporting`).
4. The window closes and OWOX Data Marts saves the Credential. In a Data Mart, the new Credential is selected in the **Credential** field.
5. In the Data Mart's connector configuration, check that this Credential is selected and enter the **Account URNs**, as described in the [Getting Started guide](GETTING_STARTED.md#set-up-the-connector). The **Account URNs** field lists the ad accounts that this Credential can see.

![LinkedIn Ads Continue with LinkedIn](res/linkedin_ads_signin.png)

To check the connection later, open the Credential on the **Credentials** page: the button shows **Connected as** with the Credential's name (**LinkedIn Ads**, unless you changed it).

To enter your own app's values instead, click **Manually** under the button. **Back to OAuth** returns to the button.

Open the Credential and click the button again to reconnect when LinkedIn stops accepting the grant, for example after you revoke the access or the signed-in user loses access to the ad account.

## Refresh Token

Use this method when you need manual credentials. If you already used **OAuth**, skip this section.

## Step 1: Create a LinkedIn App

Visit the [LinkedIn Developer portal](https://developer.linkedin.com/ ).

Click the **Create App** button.

![LinkedIn creating app](res/linkedin_createapp.png)

Enter your **App Name** and paste the link to your company's LinkedIn page into the **LinkedIn Page** field.  

 ![LinkedIn app name](res/linkedin_appname.png)

Upload your app logo, check the box to accept the legal agreement, and click the **Create App** button.  

 ![LinkedIn app creating](res/linkedin_create.png)

## Step 2: Verify the App

Go to the **Settings** tab and click the **Verify** button. Share the link with the administrator of your LinkedIn company page. The administrator must verify the app to grant it access to company data.

 ![LinkedIn app verifying](res/linkedin_verify.png)

 ![LinkedIn verifying](res/linkedin_verify_process.png)

 Please, ensure that the app is verified:

 ![LinkedIn verified](res/linkedin_verified.png)

## Step 3: Request Access to the API

Once your app is verified, navigate to the **Products** tab and request access to the necessary APIs.

If you need access to **advertising data**: to retrieve campaign performance, audience insights, ad creatives, and other paid media metrics, request access to the **Advertising API**.

![LinkedIn app request](res/linkedin_request.png)

> ⏳ Approval may take up to **24 hours**. You will receive a confirmation email once your request is approved.

![LinkedIn request accepted](res/linkedin_accepted.png)

When access is granted, the **Advertising API** will appear under the **Added Products** section on the Products page.

![LinkedIn Adv API added](res/linkedin_addedapi.png)

## Step 4: Generate a Refresh Token

Navigate to the **Auth** tab of your LinkedIn app.

Copy the Client ID and Primary Client Secret, you will need it later.

![LinkedIn Ads Credentials](res/linkedin_clientsecret.png)

Click **OAuth 2.0 tools** on the right-hand side of the page.

![LinkedIn OAuth](res/linkedin_oauth.png)

Click the **Create token** button to begin the authorization process.

![LinkedIn Token](res/linkedin_createtoken.png)

---

If you see the following error message:  
_"There aren't any scopes available for this app. Select another app or visit your app's product settings to request API access,"_  
make sure you've requested and received approval for the necessary APIs in **Step 3**.

![LinkedIn Scopes Error](res/linkedin_error.png)

---

Select the required scopes for **advertising data** access:

- `r_ads`  
- `r_ads_reporting`

![LinkedIn Scopes](res/linkedin_scope.png)

After selecting the appropriate scopes, click **Request access token**.

![LinkedIn Request token](res/linkedin_requesttoken.png)

On the next screen, click **Allow** to authorize the app.

![LinkedIn Allow access](res/linkedin_allow.png)

## Step 5: Save the Refresh Token

After the token is generated, **copy and securely store your Refresh Token**.

> ⚠️ **Important:**  
> Make sure you are copying the **Refresh Token**, not the **Access Token**.  
> The **Refresh Token** is located at the **bottom** of the page.

![LinkedIn Copy token](res/linkedin_copytoken.png)

## ✅ You’re Ready to Go

Save the **Client ID**, **Primary Client Secret**, and **Refresh Token** in a Credential (on the **Credentials** page, or in the **Credential** field of the Data Mart's connector configuration). If the Credential form shows **Continue with LinkedIn**, click **Manually** first. Then use the Credential as described in the [Getting Started guide](GETTING_STARTED.md) to connect to LinkedIn Ads data source.

If you encounter any issues:

1. Please [visit Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) first
2. If you want to report a bug, please [open an issue](https://github.com/OWOX/owox-data-marts/issues)
3. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions) to ask questions or propose improvements
