# Try Mercado Atlas on your own computer

Everything runs on your machine. Nothing is sent anywhere: text messages are not sent but written to the API's window, and every account is a local test account.

## 1. Install once

- **Docker Desktop**: https://www.docker.com/products/docker-desktop. Start it and leave it running.
- **Node.js 22 or later** (the LTS download): https://nodejs.org.
- **Git**: https://git-scm.com.

Then, in a terminal (PowerShell on Windows, Terminal on a Mac):

```
corepack enable
git clone https://github.com/Shad-code725/Triple_Axis_-E-Commerce-.git
cd Triple_Axis_-E-Commerce-
pnpm install
```

## 2. Start the services

```
cp .env.example .env          # on Windows PowerShell: copy .env.example .env
pnpm local:up                 # PostgreSQL, Redis, file storage and the virus scanner, in Docker
pnpm local:setup              # creates the database tables and the demo world
pnpm --filter @mercado-atlas/shared --filter @mercado-atlas/api --filter @mercado-atlas/web build
```

The first `pnpm local:up` downloads the images, which takes a few minutes. The virus scanner needs about a minute more before uploads are checked.

## 3. Run the app (two terminal windows)

Window 1, the API. **Keep it visible: the SMS codes appear here.**

```
pnpm --filter @mercado-atlas/api start
```

Window 2, the website:

```
pnpm --filter @mercado-atlas/web start
```

Open http://localhost:3000.

## 4. Make the test accounts

With both windows running, in a third window:

```
pnpm local:demo-accounts
```

| Sign in with | Is | Use it to |
|---|---|---|
| `seller@demo.example.test` | owner of the seller Demo Duka Ltd, unverified | get verified, run the team |
| `buyer@demo.example.test` | owner of the business buyer Demo Cafe Ltd, unverified | basic verification |
| `enterprise@demo.example.test` | owner of the enterprise Demo Hotel Ltd, unverified | full verification |
| `shopper@demo.example.test` | a shopper | be invited to a team |
| `officer@demo.example.test` | verification officer | check documents and decide |
| `admin@demo.example.test` | admin | suspend and restore, the audit log |

The password for all of them is `mercado demo password`. The admin must set up an authenticator app at the first sign-in (Google Authenticator, Microsoft Authenticator or similar). Choose to enter the key by hand, and type in the key the screen shows.

You can also sign up as a new person at http://localhost:3000/start. The 6-digit SMS code is printed in window 1, on a line that reads `otp_verify_phone {"code":"123456"}`.

## 5. Things to try

**Get a seller verified**
1. Sign in as `seller@demo.example.test`. You land on **Get verified**.
2. Press **Start verification**, then send each document. A small PDF, JPEG or PNG will do. Each one shows *Being checked*, then *Checked* or the reason it was refused. Fill in the shop's district and sector.
3. In a private window, sign in as `officer@demo.example.test`, open the **Verification queue**, open the case, view the documents, and approve it, reject it or ask for more information.
4. Back as the seller, the status shows the decision.

**Run a team**
1. As the seller, open **Home**, then **Team** on Demo Duka Ltd.
2. Invite `shopper@demo.example.test` as stock clerk, with a spend limit if you like.
3. Sign in as the shopper: the invitation is on **Home**. Accept it.
4. As the seller, change their role or remove them. The last owner cannot be removed.

**Your own account**
- **Profile**: change your name or number (a new number is confirmed with an SMS code from window 1) and your choices about offers.
- **Security**: as a seller or enterprise owner, turn the authenticator app on, make new recovery codes or turn it off, and sign out of every device.

**Back office (admin)**
- **Suspend or restore** an organisation or a person by their ID (an officer sees the organisation ID on its case in the verification queue).
- **Audit log**: the tamper check, and a search of every privileged action.

## Stop and start again

- Stop: Ctrl+C in windows 1 and 2, then `pnpm local:down`. Your data stays.
- Start empty: `pnpm local:reset`, then `pnpm local:setup` and `pnpm local:demo-accounts`.

## If something goes wrong

- *"We could not reach Mercado Atlas"*: the API in window 1 is not running.
- An upload stays *Being checked*: the virus scanner is still starting. Wait a minute.
- *Too many requests* or *Too many wrong passwords*: wait the time shown, or reset the password.
