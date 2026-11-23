# MongoDB Worker

The API initializes MongoDB and indexes at startup. Reminder sweeps and FCM delivery run in a separate worker process so API startup does not schedule duplicate jobs.

Build and run on Windows PowerShell:

```powershell
npm --prefix backend run build
npm --prefix backend run worker:mongodb
```

The worker reads the same `MONGODB_URI` as the API. It generates operational reminders every 15 minutes, polls every 15 seconds, and processes batches of up to 25. Leases, retries, and idempotency are persisted in MongoDB. It handles `SIGINT` and `SIGTERM` by stopping work and closing the client.

FCM is optional. Configure `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, and `FCM_PRIVATE_KEY` only in the backend environment to enable push delivery. Without these settings, in-app reminders continue and the worker does not dispatch push notifications. Never print credentials or provider responses.

The worker uses MongoDB mocks in automated tests. Verify replica-set behavior, scheduling, and external FCM delivery in an isolated environment before production operations.
