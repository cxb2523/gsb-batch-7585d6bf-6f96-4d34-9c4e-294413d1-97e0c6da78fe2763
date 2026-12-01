// Se ejecuta antes de cargar cualquier módulo del backend (vía --import).
// Los esquemas Zod de config/env.ts exigen estas variables en el momento del
// import, así que hay que definirlas ANTES de importar db/redis/servicios.
process.env.NODE_ENV ??= "test";
process.env.DATABASE_URL ??= "postgres://localhost:5432/nexus_test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.JWT_SECRET ??= "test-jwt-secret-test-jwt-secret-0123456789";
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-test-refresh-secret-9876543210";
