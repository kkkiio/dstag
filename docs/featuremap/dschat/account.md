# Workspace access

People can sign in and sign out on a shared computer.

## Sub-features

- `account-login` opens Alice's workspace.
- `account-logout` protects the workspace after reload.

## How to get to it (user POV)

- Enter the account email and password and choose Sign in.
- Open the account menu in the sidebar and choose Sign out.

## Driving it with control-dstag

Preconditions:

- Start with `control-dstag launch --fixture signin`. The first screen asks for credentials.

- **Sign in.** `control-dstag browser login` → `control-dstag browser wait --role button --name 'Account menu'`. Alice appears in the sidebar.
- **Sign out.** `control-dstag browser click --role button --name 'Account menu'` → `control-dstag browser click --role menuitem --name 'Sign out'` → `control-dstag browser reload` → `control-dstag browser wait --role button --name 'Sign in' --exact`. The login page remains after reload.

## Gotchas

- The disposable account belongs to one run. Use browser login to sign in again.
