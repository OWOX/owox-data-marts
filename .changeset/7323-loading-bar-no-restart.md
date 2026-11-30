---
'owox': minor
---

**The loading bar no longer jumps back to the start while requests are running**

The bar at the top of the OWOX Data Marts web interface shows that the app is waiting for a response. Previously, when one action sent several requests one after another, the bar ran to the end, dropped back to the start and ran again for each of them, so the screen twitched and the bar said nothing about how much was left. Now requests that follow each other closely share one bar: it moves forward only and completes once, when the last of them finishes.

<!-- markdownlint-disable-file MD041 MD036 -->
