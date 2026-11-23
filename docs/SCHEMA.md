# MongoDB Collections and Financial Integrity

The production application stores data in the MongoDB collections registered in `backend/src/db/mongo/collections.ts`. Model interfaces live under `backend/src/db/mongo/domains/models.ts`; indexes are defined in `backend/src/db/mongo/indexes.ts` and initialized during service startup.

Business IDs and references are strings. Monetary values use integer paise. Customer payments, refunds, karigar payouts, stock movements, expense audit snapshots, order status history, and attendance are retained as separate records rather than flattened into mutable balances. Operations that update multiple collections use MongoDB transactions and require a replica set or compatible sharded deployment.

Legacy SQLite schema details remain available only to the explicitly invoked migration tooling. They do not define application startup or runtime persistence.
