# Chowkidar report: 2026-12-22-6

Good morning! Automatic fixing got something merged overnight, and something still needs a person to look at it.

- Started: 2026-12-22 22:00 IST (2026-12-22 16:30 UTC)
- Ended: 2026-12-23 04:29 IST (2026-12-22 22:59 UTC)
- Eligible issues still open: 0

| Tried | Merged | Rejected | Reverted |
| ---: | ---: | ---: | ---: |
| 28 | 27 | 1 | 0 |

## Needs you

- `javascript:S5332` in `test/res.redirect.js:13`: this will not be tried again. Fix it by hand, or close the issue in SonarQube.

## Rejected

- `javascript:S5332` in `test/res.redirect.js:13`
  - Not allowed in a protected folder: test/res.redirect.js:13 changes an address in only one place of a test
  - In plain words: The fix for the insecure http address was rejected because it changes an address in only a lone spot of a test, which is not allowed in a protected folder.

## Merged

- `javascript:S7773` in `test/app.param.js:13` ([pull request](https://github.com/Arzentavis/express/pull/10))
- `javascript:S7773` in `test/app.param.js:45` ([pull request](https://github.com/Arzentavis/express/pull/11))
- `javascript:S2871` in `test/app.router.js:308` ([pull request](https://github.com/Arzentavis/express/pull/12))
- `javascript:S2871` in `test/app.router.js:324` ([pull request](https://github.com/Arzentavis/express/pull/13))
- `javascript:S2871` in `test/app.router.js:340` ([pull request](https://github.com/Arzentavis/express/pull/14))
- `javascript:S2871` in `test/app.router.js:356` ([pull request](https://github.com/Arzentavis/express/pull/15))
- `javascript:S2871` in `test/app.router.js:372` ([pull request](https://github.com/Arzentavis/express/pull/16))
- `javascript:S2871` in `test/app.router.js:388` ([pull request](https://github.com/Arzentavis/express/pull/17))
- `javascript:S2871` in `test/app.router.js:412` ([pull request](https://github.com/Arzentavis/express/pull/18))
- `javascript:S5332` in `test/req.get.js:32` ([pull request](https://github.com/Arzentavis/express/pull/19))
- `javascript:S7773` in `test/res.cookie.js:74` ([pull request](https://github.com/Arzentavis/express/pull/20))
- `javascript:S5332` in `test/res.location.js:14` ([pull request](https://github.com/Arzentavis/express/pull/21))
- `javascript:S5332` in `test/res.location.js:27` ([pull request](https://github.com/Arzentavis/express/pull/22))
- `javascript:S5332` in `test/res.location.js:115` ([pull request](https://github.com/Arzentavis/express/pull/23))
- `javascript:S5332` in `test/res.location.js:198` ([pull request](https://github.com/Arzentavis/express/pull/24))
- `javascript:S5332` in `test/res.location.js:209` ([pull request](https://github.com/Arzentavis/express/pull/25))
- `javascript:S5332` in `test/res.location.js:253` ([pull request](https://github.com/Arzentavis/express/pull/26))
- `javascript:S5332` in `test/res.location.js:275` ([pull request](https://github.com/Arzentavis/express/pull/27))
- `javascript:S5332` in `test/res.redirect.js:18` ([pull request](https://github.com/Arzentavis/express/pull/28))
- `javascript:S5332` in `test/res.redirect.js:54` ([pull request](https://github.com/Arzentavis/express/pull/29))
- `javascript:S5332` in `test/res.redirect.js:69` ([pull request](https://github.com/Arzentavis/express/pull/30))
- `javascript:S5332` in `test/res.redirect.js:86` ([pull request](https://github.com/Arzentavis/express/pull/31))
- `javascript:S5332` in `test/res.redirect.js:135` ([pull request](https://github.com/Arzentavis/express/pull/32))
- `javascript:S5332` in `test/res.redirect.js:152` ([pull request](https://github.com/Arzentavis/express/pull/33))
- `javascript:S5332` in `test/res.redirect.js:183` ([pull request](https://github.com/Arzentavis/express/pull/34))
- `javascript:S5332` in `test/res.redirect.js:200` ([pull request](https://github.com/Arzentavis/express/pull/35))
- `javascript:S7773` in `test/res.status.js:196` ([pull request](https://github.com/Arzentavis/express/pull/36))

## Skipped

- `javascript:S5332` in `test/req.get.js:33`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:19`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:32`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:120`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:199`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:210`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:254`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.location.js:276`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:59`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:75`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:93`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:142`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:159`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:190`: The issue was already FIXED before the fix started
- `javascript:S5332` in `test/res.redirect.js:207`: The issue was already FIXED before the fix started
