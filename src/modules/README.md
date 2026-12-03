# Feature modules

Every Morse feature gets its own folder here, for example:

```
modules/
  auth/        registration, login, tokens, sessions
  users/       profiles, usernames, privacy settings
  chat/        live text over WebSocket
  rooms/       rooms, invites, roles
```

A module folder holds its module, controllers/gateways, services, DTOs and unit tests
(`*.spec.ts`). Register the module in `src/app.module.ts`.

Infrastructure (config, database, Redis, health) lives in `src/core` and is available to every module.
