# ResupplyLocker for WEBFISHING

Play WEBFISHING on an [illicit.page](https://illicit.page) cloud profile. Your wallet, fish and cosmetics live in your Illicit inventory on the web, and your level, journal, quests and upgrades are cloud-saved, so the same character follows you to any PC.

## Install

Install with r2modman, Gale or the Thunderstore Mod Manager. GDWeave and Lure are installed automatically as dependencies. Launch WEBFISHING through the mod manager while Steam is running.

A small red lightning bolt in the top-left of the main menu means the mod loaded.

## Use

1. Sign in to illicit.page once with the same Steam account you play WEBFISHING on.
2. In the WEBFISHING main menu, click the cloud button beside the save selector.
3. Leave the host as `https://illicit.up.railway.app` unless you run your own Illicit API.
4. Optional, first connect only: keep **Bring this save's level, journal and upgrades** ticked to seed the cloud profile from the save you currently have loaded.
5. Click **Connect Cloud Profile**, then play as normal.

Picking one of the four normal save slots switches back to offline play. Those slots are never modified or deleted by this mod.

## What is synced

| Data | Where it lives |
| --- | --- |
| Money | Illicit API wallet (server-authoritative) |
| Fish, items, cosmetics owned | Illicit inventory, WEBFISHING page (server-authoritative, tradable on the web) |
| Level, XP, journal, quests, rod/bait/lure upgrades, buddies, equipped cosmetics | Illicit cloud save, uploaded every few seconds while playing |
| Native save slots 1-4 | Your PC only, untouched |

Money and items are never copied from a local save. Imports only carry progression.

## Notes

- Requires a legitimate Steam copy; the mod signs in with a Steam auth ticket and never sees a password.
- Lobbies opened on a cloud profile only list and accept players on the same Illicit instance.
- Logs: `GDWeave/GDWeave.log` in your mod manager profile folder.
