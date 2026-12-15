# Cloud billing

Plans, top-up credits and credit consumption for projects in OWOX Cloud. The feature is on when the backend has
`CLOUD_BILLING_ENABLED=true`; `CLOUD_BILLING_API_ORIGIN` is the address of the billing API.

Plans, prices and packages come from the billing API. This folder holds the display names of some plans and the rules for
what to show.

## Screens

| Screen                               | File                    | What it does                                                                   |
| ------------------------------------ | ----------------------- | ------------------------------------------------------------------------------ |
| Plans and pricing                    | `AppPricing.tsx`        | Plan cards, the choice of a credit package, checkout, a link to top-up credits |
| Project settings, Subscription       | `Subscription.tsx`      | Plan details, unused one-time credits, the top-up block                        |
| Top-up block                         | `BuyCredits.tsx`        | Fixed packs and "Other amount", a hint when a pack is cheaper, checkout        |
| Project settings, Credit consumption | `CreditConsumption.tsx` | The month's balance with the credits left, and consumption by month            |
| Return from checkout                 | `AppCheckoutResult.tsx` | The payment status and the way back to the plans or the subscription           |

## Plans with credit packages

Each card shows two main numbers: the runs per month and the price. When a plan has several packages for one billing
period, the number of runs is also the list of packages. The chosen package stays selected when the user changes the
billing period. If the new period has no package with the same currency and credits, the card selects the first one.

For a yearly plan the card shows the monthly price of the same package crossed out next to the yearly price. It appears
only when paying yearly costs less and the saving is still visible after the yearly price is rounded to whole units.
"Save up to N%" compares the exact prices.

The billing API returns the price of a run in credits for the current project. Without that price the card shows credits
instead of runs. The runs and the price of one run are estimates: they use the highest rate of the project's run types,
and billing rounds the monthly usage of each run type.

**To add a plan:** publish it in the billing API: the page shows every plan that the API returns. Add the plan to
`planCopy` in `AppPricing.tsx` under its `internalName`, for example `my_plan_2027_01`, only if it needs another display
name or the "Recommended" badge. Without that entry, the product and the subscription must have the same name in the
billing API: the card finds the current plan by this name.

## Top-up credits

Top-up credits are a one-time purchase. They are used after the monthly credits of the plan and carry over to the next
month.

| Who                                                            | What they see                                     |
| -------------------------------------------------------------- | ------------------------------------------------- |
| Editor or Admin on an eligible plan                            | The top-up block and the link on the pricing page |
| Project on a plan that cannot buy credits (`available: false`) | Unused credits, without the purchase              |
| Viewer                                                         | Unused credits, without the purchase              |

The billing API decides whether a plan can buy credits. Do not repeat that rule here. If the plan stops being eligible
while the page is open, the block disappears, but the message about a refused purchase stays.

The Subscription screen shows unused one-time credits as "Extra credits left", because they include the starting credits
of the Free plan as well as top-ups. A project that still has its first Free plan sees "Credits left".

## Billing API

| Endpoint                                     | Used for                                                       |
| -------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/stripe/app-pricing`                | Plans and packages; `seats` is `null` for plans without seats  |
| `POST /api/stripe/app-checkout-sessions`     | Checkout of a plan; `creditsPerMonth` selects the package      |
| `GET /api/stripe/app-top-up`                 | Credit packs and `available`                                   |
| `POST /api/stripe/app-top-up-sessions`       | Checkout of credits; `credits` only for "Other amount"         |
| `GET /api/stripe/app-checkout-sessions/{id}` | Payment status; `mode` tells a plan from credits               |
| `GET /api/bi-projects/balance`               | Credits; `remainingOneTimeCredits` is the unused one-time part |
| `GET /api/billing/subscription-details`      | The current plan                                               |
| `GET /api/consumption/project-summary`       | Consumption of the selected month                              |
| `GET /api/consumption/run-price`             | Credits per run, `null` when the project has no such price     |

## Deployment

Deploy the billing API first, then this app, and only then publish plans with packages:

- This app also works with the previous billing API. It sends `creditsPerMonth` only when a price has several packages
  and hides top-up credits and the number of runs when the API answers 404. The credit balance of Free projects is then
  wrong: the previous API returns their totals for the whole Free subscription, so the "this month" labels do not match,
  and "Credits left" can differ from what the project really has.
- An older version of this app cannot select a package, so its users could not buy such a plan.

## Tests

From `apps/web`:

```bash
npx vitest run src/features/cloud-billing
```
