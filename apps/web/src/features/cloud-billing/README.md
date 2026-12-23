# Cloud billing

Plans, top-up credits and credit consumption for projects in OWOX Cloud. The feature is on when the backend has
`CLOUD_BILLING_ENABLED=true`; `CLOUD_BILLING_API_ORIGIN` is the address of the billing API.

Plans, prices and packages come from the billing API. This folder holds the display names of some plans and the rules for
what to show.

## Screens

| Screen                               | File                    | What it does                                                                   |
| ------------------------------------ | ----------------------- | ------------------------------------------------------------------------------ |
| Plans and pricing                    | `AppPricing.tsx`        | Plan cards, the choice of a credit package, checkout, a link to top-up credits |
| Project settings, Subscription       | `Subscription.tsx`      | Plan details, unused one-time credits and their terms, the top-up block        |
| Top-up block                         | `BuyCredits.tsx`        | Fixed packs or preset amounts, "Other amount", the runs they cover, checkout   |
| Project settings, Credit consumption | `CreditConsumption.tsx` | The credits left (`BalanceSummary.tsx`), and consumption by month              |
| Return from checkout                 | `AppCheckoutResult.tsx` | The payment status and the way back to the plans or the subscription           |

## Plans with credit packages

Each card shows two main numbers: the credits per month and the price. When a plan has several packages for one billing
period, the number of credits is also the list of packages. The chosen package stays selected when the user changes the
billing period. If the new period has no package with the same currency and credits, the card selects the first one.

For a yearly plan the card shows the monthly price of the same package crossed out next to the yearly price. It appears
only when paying yearly costs less and the saving is still visible after the yearly price is rounded to whole units.
"Save up to N%" compares the exact prices.

The quantity in Stripe Checkout is the credits for the whole billing period. For a yearly plan that is 12 times the
monthly number, so the card names it too: "$288 billed yearly for 180 credits".

The billing API returns the price of a run in credits for the current project. With that price the card also shows the
runs and the price of one run, marked with "≈". They are estimates: they use the highest rate of the project's run types,
and billing rounds the monthly usage of each run type.

**To add a plan:** publish it in the billing API: the page shows every plan that the API returns. Add the plan to
`planCopy` in `AppPricing.tsx` under its `internalName`, for example `my_plan_2027_01`, only if it needs another display
name or the "Recommended" badge.

A project with a paid plan cannot change it here. Every card shows "Contact support", and the line above the cards names
the current plan, its monthly credits and its billing period, with a link to the Subscription screen. Free projects see
"Select plan" and no such line.

## Top-up credits

Top-up credits are a one-time purchase. They are valid for one year and are used after the monthly credits of the plan.

| Who                                                            | What they see                                                           |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Editor or Admin on an eligible plan                            | The top-up block and the links to it                                    |
| Project on a plan that cannot buy credits (`available: false`) | Unused credits, without the purchase                                    |
| Viewer on an eligible plan                                     | The same, but the button to pay is disabled and a note says whom to ask |

The billing API decides whether a plan can buy credits. Do not repeat that rule here. If the plan stops being eligible
while the page is open, the block disappears, but the message about a refused purchase stays. The block and the links stay
hidden until the API has answered successfully once; an error with "Retry" appears only when a later request fails.

The top-up block has a card for each pack. When no packs are sold, it offers the credits that $30, $50 and $100 buy at the
price of one credit, rounded down to whole credits and only within the limits for "Other amount". If the entered number is
the same as in a pack, the block buys the pack. The app sends a price and a number of credits, never an amount. The number
of runs is an estimate, as on the pricing page. The height of the block does not depend on the selection: the last row of
each card is as high as the number field, and messages replace the text next to the button.

The "Buy top-up credits" links on the pricing page and on Credit consumption pass `topUpLinkState`. The Subscription page then scrolls to the block
and its border blinks three times. This happens once for each click: a reload, Back or a click on the tab does not repeat it.

The Subscription screen shows all unused one-time credits as "Top-up credits left" (`TopUpCreditsLeft.tsx`). They also
include the starting credits of the Free plan and credits added by hand. The Free plan shows 0 when nothing is left; other
plans hide the number.

The billing API lists how many credits are left for each last day of use. It uses the oldest credits first. One date is
shown next to the number. Several dates are in a list that opens from the info button on hover, focus or tap. Credits
without a date, such as the starting credits of the Free plan, do not expire. "Expires soon" appears 30 days before the
last day, with the number of credits when only some of them expire soon. The billing API removes expired credits once a
day, so for a few hours they can be shown as "Expired". Until then they can still be used and count as credits left.

## Credit balance

The card on Credit consumption shows how many credits are left and, below, how many were used this month. With credits from
several sources it also lists them in the order in which the billing API uses them:

| Part             | What it contains                                                                   | Shown                                                                    |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Plan credits     | The rest of the month's credits. They are valid until the end of the month         | When some are left; on a plan that renews every month, also when it is 0 |
| Starting credits | Credits without an expiration date. Only on the Free plan                          | When some are left                                                       |
| Top-up credits   | Other one-time credits. On a paid plan, all of them, as on the Subscription screen | When some are left                                                       |

- One source needs no list: the card shows only the total.
- On the Free plan, credits that were added by hand before credits got a term also have no date, so they count as starting
  credits. The billing API does not tell them apart.
- A plan without credits (`NOT_PAID`, or a paid plan with nothing available and no credits of its own, such as Pay As You
  Go) has only usage. The card is then called "Credit usage".
- The card waits for the current plan. If the plan cannot be loaded, the card shows what the balance alone tells: the total
  is correct, but plan credits that are used up are not listed.

## Billing API

| Endpoint                                     | Used for                                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /api/stripe/app-pricing`                | Plans and packages; `seats` is `null` for plans without seats                                                          |
| `POST /api/stripe/app-checkout-sessions`     | Checkout of a plan; `creditsPerMonth` selects the package                                                              |
| `GET /api/stripe/app-top-up`                 | Credit packs and `available`                                                                                           |
| `POST /api/stripe/app-top-up-sessions`       | Checkout of credits; `credits` for every purchase at the price of one credit, packs omit it                            |
| `GET /api/stripe/app-checkout-sessions/{id}` | Payment status; `mode` tells a plan from credits                                                                       |
| `GET /api/bi-projects/balance`               | Credits; `remainingOneTimeCredits` is the unused one-time part, `unusedOneTimeCredits` lists it by the last day of use |
| `GET /api/billing/subscription-details`      | The current plan                                                                                                       |
| `GET /api/consumption/project-summary`       | Consumption of the selected month                                                                                      |
| `GET /api/consumption/run-price`             | Credits per run on the pricing page and in the top-up block, `null` when the project has no such price                 |

## Deployment

Deploy the billing API first, then this app, and only then publish plans with packages:

- This app also works with the previous billing API. It sends `creditsPerMonth` only when a price has several packages
  and hides top-up credits and the number of runs when the API answers 404. The credit balance of Free projects is then
  wrong: the previous API returns their totals for the whole Free subscription, so "used this month" does not match, and
  the credits left can differ from what the project really has. A paid plan that is not billed again shows no number of
  credits on the Subscription screen.
- An older version of this app cannot select a package, so its users could not buy such a plan.

## Tests

From `apps/web`:

```bash
npx vitest run src/features/cloud-billing
```
