ALTER TABLE "native_jobs" DROP CONSTRAINT "native_jobs_pkey";
ALTER TABLE "native_jobs" ADD PRIMARY KEY ("tenant_id", "id");
