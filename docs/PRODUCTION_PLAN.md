# Flowmeter Production Backend Plan

## Status and scope

This is the target architecture and delivery checklist, not a claim that the system is production-ready today. The isolated `terraform/production/` stack has been applied to the AWS `dev` environment, including the initial authenticated read API and redesigned dashboard. This is separate from the legacy lab stack; several production capabilities and acceptance gates are still outstanding. See [PROJECT_STATUS_HANDOFF.md](./PROJECT_STATUS_HANDOFF.md) for the current delivered state and immediate next steps.

The initial target is 24 flowmeters in `ap-south-1` (Mumbai), with low recurring AWS cost, company-level data isolation, a Java backend, and no always-on EC2, Application Load Balancer, or NAT Gateway. The accepted long-term retention target is one-minute summaries for 10 years; optional high-resolution samples are retained for only about 24 hours.

## Current-state gaps to close

The original deployment remains in the legacy `terraform/` root and `dashboard/` folder. `terraform/production/` is a separate stack currently deployed to `dev`; the directory name does not mean that production acceptance is complete:

- Firmware now samples and publishes a telemetry summary every 10 seconds. Failed publishes remain aggregated in RAM; this is not power-loss-safe store-and-forward, and PubSubClient does not confirm AWS rule delivery.
- The 10-second cloud interval creates roughly six times the ingest and storage writes of the original one-minute target; cost estimates below still assume one-minute summaries and need recalculation before production rollout.
- The production Terraform now routes per-device storage choices through retained MQTT settings and separate Basic Ingest rules. This avoids a registry lookup on each telemetry message and keeps the existing buffered Firehose path; these changes have not yet been applied to the deployed dev stack.
- The new API authorizes reads using Cognito `sub` plus trusted membership/device records. The endpoints for provisioning, user/device administration, exports, and remote settings are not implemented.
- The new Aggavant dashboard is deployed with Cognito Hosted UI and the API; it is a read-only MVP. User management, reports, analytics history, and other actions are not yet wired to backend endpoints.
- The legacy Cognito Identity Pool still permits unauthenticated identities and the legacy dashboard still has direct IoT access. Do not expose that legacy dashboard to customers.
- The ESP32 setup access point now requires a unique 8-63 character `SETUP_AP_PASSWORD` in the private device `Secrets.h` and fails closed if it is missing. The local configuration server still lacks authenticated commissioning controls; signed OTA, flash/NVS protections, and credential rotation remain launch requirements.
- The legacy Terraform root uses local state and a `prod` default. Before a production deployment, configure and verify a separate encrypted, versioned remote state backend, production account/configuration, and reviewed plan. The current dev deployment has not passed production security review or acceptance gates.

Do not expose the legacy dashboard or guest IoT access to real customers. Do not deploy this stack to production until its remote state, account, callback URLs, device policy, and plan have been reviewed.

## Target low-cost architecture

```text
ESP32 with unique X.509 certificate
  -> AWS IoT Core Basic Ingest
  -> firmware routes each summary to the enabled storage path
  -> DynamoDB summary table with about 90-day TTL
  -> optional existing Firehose buffer to private S3 archive

Browser
  -> S3 + CloudFront static dashboard
  -> Cognito User Pool sign-in
  -> API Gateway HTTP API (JWT authorizer)
  -> Java AWS Lambda functions
  -> DynamoDB recent data and private S3 archive
```

Use managed, pay-per-request services. Do not create EC2 instances, an ALB, or a NAT Gateway for the initial 24-device service. Keep Lambda outside a VPC unless a specific private resource requires VPC access; a VPC/NAT design adds cost and operational complexity. Same-region AWS service calls still require IAM authorization and encryption.

### Device ingestion and retention

1. Change routine ESP32 telemetry from one message per second to one per 10 seconds. Keep alarm/event reporting immediate and separate from the periodic sample.
2. Use AWS IoT Core Basic Ingest for eligible telemetry. Configure the reserved Basic Ingest topic and IoT Rule deliberately; Basic Ingest can avoid regular MQTT messaging charges, but IoT Rule processing/actions and downstream services remain billable.
3. For the ₹300–₹400 annual AWS target, do not write every 10-second sample as a separate DynamoDB item. Keep the samples in a bounded device-side queue until upload.
4. If 10-second cloud history for the latest 24 hours is required, upload compact hourly batches to a private S3 bucket and expire them after approximately one day. S3 lifecycle expiration is asynchronous, so do not treat it as an exact 24-hour deletion deadline. The API may return these objects only after checking the user's company/device authorization.
5. Keep summaries in DynamoDB for about 90 days using TTL. When S3 is enabled for a flowmeter, send its summaries through the existing buffered Firehose delivery path to the private S3 archive; do not add a per-device archive Lambda or index.
6. Deliver per-device storage settings to firmware only when a user changes a toggle. Firmware persists them and chooses the DynamoDB-only or DynamoDB-plus-Firehose Basic Ingest topic. This avoids a paid per-message registry lookup; a firmware rollout is required for the controls to take effect.
7. Keep alarms immediate and separate from historical batches. Batches must be acknowledged, retried safely, and deduplicated using stable event/sequence identifiers.
8. AWS IoT Core MQTT payloads are limited to 128 KB. An hour of uncompressed samples may exceed this limit, so use a compact encoding/compression or split it into smaller acknowledged batches. Keep the device buffer bounded and persistent across power loss; account for flash endurance.
9. Store event time in UTC and ingestion time separately. Device timestamps are useful for charts but must not determine company access.
10. DynamoDB TTL deletion is asynchronous. APIs must enforce requested time ranges even when expired rows have not yet been physically removed.

At 10-second sampling, one device produces about 3,153,600 raw samples per year. One-minute summaries produce 525,600 summary records per year; 90 days of recent summaries is about 129,600 DynamoDB items. A 10-year archive contains about 5,256,000 summary records per device, or roughly 1.6–2.5 GB uncompressed using the current estimated summary size. With hourly S3 batches, the optional 24-hour detailed-data window is about 24 objects per device at a time, rather than 8,640 DynamoDB items. These are planning assumptions, not billing guarantees.

### Java API and dashboard

- Host the static dashboard in a private S3 origin served through CloudFront; block public S3 access. Use HTTPS and a restricted CORS policy.
- Use a Cognito User Pool for sign-in and API Gateway HTTP API JWT authorization. Do not use an unauthenticated Identity Pool or give browser code direct DynamoDB or telemetry IoT permissions.
- Implement stateless Java Lambda handlers for dashboard reads, device/user administration, reports, and exports. Keep telemetry ingestion on the IoT Rule path so a dashboard/API Lambda is not invoked for every sample.
- Use bounded DynamoDB `Query` operations with pagination and explicit time limits; do not use table scans for dashboard requests.
- Implement exports server-side. Authorize the requested devices/company before creating any CSV or temporary download link; private S3 objects and short-lived pre-signed URLs may be used for larger exports.
- Publish remote settings only through a separately authorized backend operation. Validate the caller's role and device/company assignment, validate allowed setting names and ranges, and write an audit record. Never let a user-supplied device ID bypass the assignment check. Retain the storage settings so an offline device receives the latest values when it reconnects.
- Poll the API at a reasonable interval (for example 30–60 seconds), cache latest values where appropriate, and avoid one-second browser polling across all devices.

### Data and tenant model

- Keep a device registry that maps each immutable `deviceId` to exactly one `companyId` and records its certificate/Thing identity, model, state, and provisioning history.
- Keep user-to-company membership and roles in trusted server-managed records. Cognito claims may identify a user and broad role; mutable browser state or a company name in a request is not an authorization source.
- The API validates the JWT signature, issuer, audience/client, expiry, and required role, then derives allowed company/device IDs from trusted membership and registry data for every request.
- Use a queryable DynamoDB key design for device/time-range reads. A device ID from `clientId()` is acceptable only when IoT policy and certificate-to-Thing attachment enforce the matching Thing identity. Do not use a telemetry payload's `customerId` to choose a tenant partition or grant access.
- The browser receives only the data authorized for its signed-in user. Tenant scoping applies equally to latest readings, history, charts, device lists, reports, exports, remote settings, and administrative actions.
- Add secondary indexes only for proven access patterns. Keep on-demand billing for the initial variable workload and compare provisioned/autoscaled capacity only after actual usage is stable.
- Store 90-day recent summaries in DynamoDB and query older history from S3 through an authorized backend path. Partition archive objects by trusted device identity and time (year/month/day); never make the bucket public or authorize by a user-supplied company ID.

## Security requirements

### AWS accounts, identity, and permissions

- Protect the root account with MFA; do not create root access keys. Use IAM Identity Center for named administrators and deployment access, with least-privilege permission sets.
- Separate dev/test and production resources and state. Require reviewed Terraform plans and approval before production apply.
- Disable unauthenticated Cognito identities and remove guest IoT roles/policies. Use a Cognito User Pool plus API Gateway JWT authorizer for dashboard access; require MFA for privileged/admin users and define account recovery, user offboarding, and token/session revocation procedures.
- Create separate least-privilege IAM roles for IoT Rules, each Lambda function, deployment, and operations. Limit actions and resources to the exact tables, topics, logs, and secrets required. Do not attach wildcard data access or broad managed policies.
- Keep DynamoDB inaccessible directly from browsers. Use server-side IAM roles and authorize each operation in the API.

### Device identity, firmware, and commissioning

- Provision a unique X.509 certificate and private key per physical flowmeter. Attach the certificate to its Thing, bind the MQTT client ID to that Thing, and restrict `iot:Connect`, publish, subscribe, and receive to that device's exact telemetry/status/settings topics (including the intended Basic Ingest rule path). No shared fleet certificate and no wildcard topic access.
- Store private keys securely during manufacture and provisioning; never commit them to Git, put them in dashboard configuration, log them, or return them in Terraform outputs. Define certificate rotation, lost-device handling, revocation, and replacement procedures.
- Validate the production board's support for secure boot, signed firmware/OTA, flash encryption, encrypted NVS, and rollback protection; enable supported controls and document hardware limitations. OTA updates must be authenticated, signed, staged, and recoverable.
- Protect the ESP32 setup access point and local configuration portal with a unique per-device commissioning credential, limit when commissioning mode is available, and disable or lock it after provisioning. Do not ship an open setup hotspot or default shared password.
- Protect local configuration endpoints as well as the cloud portal: require an authenticated commissioning session, validate state-changing requests, and restrict them to the intended local commissioning network.
- Remove/redact serial logging of telemetry and incoming command payloads. In particular, never print Wi-Fi passwords, private keys, tokens, or remote settings payloads.
- Validate command schemas and numeric ranges on both API and firmware. Require authorization, audit, and device acknowledgement for remote configuration changes.
- Retain TLS certificate validation and reliable time synchronization. Do not add a fallback to plaintext transport or skip certificate verification.

### API, data, and application protections

- Require HTTPS, validate request bodies and identifiers, use bounded queries, and apply API Gateway throttles/quotas. Add WAF only if the exposure and threat model justify its additional cost.
- Encrypt DynamoDB and S3 data at rest; use TLS in transit. Keep S3 Block Public Access enabled and scope bucket policies to the service roles.
- Store secrets in AWS Secrets Manager or Systems Manager Parameter Store when needed; never in source, frontend bundles, Terraform outputs, or logs.
- Use restrictive CORS origins, secure browser session handling, and no trust in local storage for roles or company assignments.
- Treat device payload fields as untrusted input. Validate payload size, numeric ranges, timestamps, device identity, and event type; reject or quarantine malformed data.

## Reliability, privacy, and operations

- Add bounded store-and-forward on the ESP32 for network outages, with retry/backoff, timestamps, sequence IDs, duplicate handling, and limits so an outage cannot exhaust device memory. Define what is dropped first if the buffer fills.
- Configure IoT Rule error handling and a replayable failure path (for example, an SQS dead-letter queue where supported by the selected rule action). Alert on rejected messages, failed writes, Lambda errors/throttles, API 4xx/5xx spikes, and devices that stop reporting.
- Enable DynamoDB point-in-time recovery for production tables and define backup/restore procedures. Test a restore before launch. TTL is retention cleanup, not a backup.
- Keep the 10-year summary archive private, encrypted, and lifecycle-managed; expire objects after the 10-year retention period, allowing for S3's asynchronous lifecycle deletion. Verify archive delivery and retrieval, and test that authorized users can retrieve their company's archive while cross-company requests are denied. Enable S3 Object Lock only if a legal or contractual immutability requirement exists; it changes deletion behavior and may affect cost.
- Use CloudWatch structured logs and metrics, but do not log full telemetry or secrets by default. Set explicit log retention (for example, 7–30 days based on operational need), alarms for failures/security events, and an AWS Budget/cost-anomaly alert.
- Enable CloudTrail management-event auditing and retain relevant security events. Define who reviews alerts and who can disable a compromised user or device certificate.
- Document incident response: isolate/revoke a device certificate, disable a user, restrict affected credentials, preserve audit evidence, assess tenant impact, restore service/data, and communicate according to customer agreements.
- Define initial service objectives with the business. Suggested starting targets for a low-cost deployment: RPO under 15 minutes for telemetry already accepted by AWS and RTO within 4 hours for a service/configuration failure. A full regional outage requires a separately priced recovery strategy; do not imply multi-region failover exists unless implemented and tested.

## Infrastructure as code and release process

- Manage all production resources in Terraform. Move Terraform state from local files to an encrypted, versioned, access-controlled remote backend with state locking; never commit state or production variables/secrets.
- Use explicit environment names and account/Region checks. Remove reliance on the current `prod` variable default; production values must be deliberate and reviewed.
- Build a CI/CD path that runs formatting, Terraform validation/plan, tests, dependency and infrastructure security checks, and requires approval for production changes. Use separate dev/staging/prod configuration and no manual console-only production changes except documented emergency procedures.
- Deploy Lambda versions/aliases and use staged or canary rollout/rollback. Keep firmware and API compatibility during staged device updates.
- Tag resources for cost allocation, owner, environment, and data classification.

## Testing and production acceptance gates

Do not launch until all of these are verified:

1. Terraform plan is reviewed for the intended production account/Region; state is remote, encrypted, locked, and recoverable.
2. Anonymous access is disabled; Cognito/JWT validation works; privileged users use MFA.
3. A device certificate can publish only as its own Thing and cannot read another device's settings or publish to another device's topic. Revoking the certificate stops its access.
4. The dashboard has no direct DynamoDB or broad IoT credentials. API tests prove cross-company denial for device lists, live data, history, reports, exports, remote settings, and user/device administration.
5. Malformed, duplicate, delayed, out-of-order, and oversized telemetry is handled safely. Optional 24-hour raw batches, 90-day DynamoDB summaries, and 10-year S3 summaries match expected values; alarms remain immediate.
6. Network loss/reconnect, device restart, certificate revocation, failed IoT Rule actions, Lambda failures, and retry/replay are exercised.
7. Backup restore and application rollback are demonstrated. Security/error alerts reach an owner, and logs contain no credentials or unnecessary customer data.
8. A 1–2 device pilot runs for at least one week; verify data correctness and AWS Cost Explorer usage. Then scale to 24 devices, monitor for 30 days, and compare actual cost against the budget before wider rollout.

## Low-cost target and 10-year retention cost

The **₹300–₹400 per meter/year** target applies to the low-cost backend with 90-day recent data and modest dashboard use; it is not guaranteed. Keeping one-minute summaries for 10 years adds S3 storage as the archive grows. At full 10-year retention, budget approximately **₹350–₹480 per meter/year** if the archive stays in S3 Standard. Cold storage can reduce storage charges if history is rarely queried and restore delays/retrieval fees are acceptable.

Assumptions: 24 active meters in `ap-south-1`, one-minute cloud summaries, optional 24-hour raw history uploaded as hourly S3 batches, no always-on compute/network infrastructure, and an illustrative planning exchange rate near ₹86 per USD. Estimates exclude hardware, SIM/mobile carrier charges, installation, engineering, and GST.

| Cost area | Target per meter/year | Design assumption |
| --- | ---: | --- |
| AWS IoT Core Basic Ingest and IoT Rules | ₹40–₹60 | Basic Ingest avoids regular MQTT messaging charges where eligible; Rules/actions are still charged. |
| DynamoDB summaries, queries, storage, and minimal backup allowance | ₹75–₹95 | About one summary write per minute; no 10-second raw item writes or unnecessary indexes. |
| S3 archive and optional short-lived raw batches | ₹50–₹95 | Planning allowance for archive requests, about 24-hour raw batches, and ₹40–₹80/year for the mature 10-year summary archive in S3 Standard; reprice using the final archive batch strategy. |
| Java Lambda and API Gateway HTTP API | ₹40–₹60 | Functions run for dashboard/API requests and scheduled archive batches, not every telemetry sample. |
| Static dashboard, CloudFront, DNS, and limited CloudWatch usage shared across 24 meters | ₹130–₹150 | No EC2, ALB, or NAT Gateway; bounded polling and short operational log retention. |
| Cognito sign-in and groups/roles | ₹0 | Assumes eligible Lite/Essentials direct sign-in under the published MAU free tier. Groups have no separate fee. |
| Low-volume email/SMS verification or MFA | ₹0–₹10 | SMS is separately charged; prefer authenticator-app MFA for privileged users. |
| **90-day recent-data profile** | **about ₹300–₹400** | **About ₹600–₹800/month for a 24-meter fleet.** |
| **Mature 10-year summary archive profile** | **about ₹350–₹480** | **About ₹700–₹960/month for a 24-meter fleet.** |

At 10 years, one-minute summaries are estimated at 1.6–2.5 GB uncompressed per meter (about 38–60 GB for 24 meters). The ₹40–₹80 archive increment is a storage-only planning estimate at full retention; archive delivery, queries, restores, and retrieval can add cost. The archive grows over time, so its storage cost is lower in the first years.

These are budget allocations, not current regional rate quotes. The existing Firehose/S3 delivery charges and actual record volume still need to be measured in a pilot. The storage toggles publish a retained settings message only when changed; they do not call DynamoDB once per telemetry sample. Actual monthly cost depends on AWS prices, request volume, log volume, email/SMS use, item sizes, data transfer, and free-tier eligibility. Recalculate with the [AWS Pricing Calculator](https://calculator.aws/) and validate with a pilot before committing to this price.

### Required choices to stay near the target

1. **Do not store each 10-second sample as a DynamoDB row.** At 10-second raw sampling plus one summary per minute, about 3.68 million writes per meter per year would consume most or all of the target before API, hosting, and monitoring costs.
2. **Persist minute summaries to DynamoDB for 90 days and archive them to S3 for 10 years.** At 525,600 summaries per year and items under 1 KB, the write volume is about 0.526 million write units per meter per year. This is a planning calculation; regional prices and indexes change the bill.
3. **Use S3 for optional 10-second cloud history for the latest day.** Keep it as short-lived hourly objects, not individual database rows. If one-minute history is sufficient for the recent view too, do not upload the raw samples.
4. **Use Basic Ingest and direct IoT Rule actions** for telemetry. Avoid a per-message Lambda and duplicate copies of the same readings. Device-side routing selects a storage rule without a per-message settings lookup.
5. **Keep the dashboard efficient:** request a company/device summary once per reasonable interval (for example 30–60 seconds), paginate history, cache latest results briefly, and generate exports only on demand.
6. **Keep the low-cost services usage-based:** Java Lambda + API Gateway HTTP API, Cognito User Pool, S3/CloudFront, and DynamoDB on-demand. Do not add EC2, ALB, NAT Gateway, multi-region replicas, WAF, or paid Cognito threat-protection tiers without a documented need and revised budget.
7. **Limit costs without removing essential controls:** no full-payload CloudWatch logs; set log retention deliberately; keep required security/audit events, backups, tenant authorization, device certificates, and error alarms. Use TOTP rather than SMS MFA where suitable.
8. **Measure per-meter cost from the bill:** for a month with 24 active devices, divide the tagged AWS cost for this platform by 24, then annualize. Track recent service cost separately from S3 archive storage/retrieval. Exclude credits from the steady-state estimate and include shared API, hosting, and monitoring usage.

Storing every 10-second reading in DynamoDB does **not** meet the low-cost target. The 10-year plan retains one-minute summaries in S3 and keeps DynamoDB limited to recent queries. If the measured AWS bill exceeds the applicable fleet target (₹800/month for the 90-day profile, or about ₹960/month after a full 10-year S3 Standard archive), review Cost Explorer before rollout or adding features. AWS Budgets provide alerts, not a guaranteed hard spending cap.

## Delivery phases

1. **Foundation:** Confirm account ownership, production requirements, tenant model, data retention, cost budget, RPO/RTO, and device provisioning method.
2. **Secure AWS baseline:** Replace guest/direct-browser IoT access, add API auth/authorization, scoped IAM, remote Terraform state, logging, backups, and budgets.
3. **Ingestion and firmware:** Implement 10-second telemetry, minute summaries, per-device storage settings, buffered Firehose delivery, per-device certificates/policies, secure commissioning, safe logging, retries, and signed update process.
4. **Dashboard/API:** Implement the Java Lambda API, tenant-scoped reads/exports, Cognito login, and server-authorized device commands.
5. **Verification:** Run automated unit/integration/tenant-isolation/security tests, restore and failure tests, and a 1–2 device pilot.
6. **Launch:** Review pilot costs and results, deploy to 24 meters in stages, monitor for 30 days, then approve broader rollout.

## AWS references

- [AWS IoT Core Basic Ingest](https://docs.aws.amazon.com/iot/latest/developerguide/iot-basic-ingest.html)
- [AWS IoT device certificates](https://docs.aws.amazon.com/iot/latest/developerguide/iot-device-certs.html)
- [API Gateway HTTP API JWT authorizers](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html)
- [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)
- [Amazon Cognito pricing](https://aws.amazon.com/cognito/pricing/)
- [Amazon DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/)
- [AWS Pricing Calculator](https://calculator.aws/)
