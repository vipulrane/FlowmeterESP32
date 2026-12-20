# Flowmeter Project Status and Handoff

_Status as of 18 December 2026_

## Current status

The redesigned dashboard and its authenticated read-only backend are deployed to the AWS `dev` environment in `ap-south-1`. The Terraform directory is named `production`, but this is **not a production-ready release**.

- Dashboard: https://d3hzkryz3rplde.cloudfront.net
- API base URL: https://ucwe31vob7.execute-api.ap-south-1.amazonaws.com
- Authentication: Cognito Hosted UI. The public page shows the sign-in screen; live tenant/device data still needs an authenticated end-to-end check.

The latest Terraform applies changed only the dashboard S3 objects (JavaScript and CSS); no infrastructure was added or destroyed. The deployed JavaScript and stylesheet returned HTTP 200. The JavaScript has no-cache headers.

## Work completed

### Firmware and device connectivity

- Firmware telemetry sampling/publishing was changed to a 10-second interval in the repository firmware and in the local flash-source copy at `C:\Users\vipul\AggavantDevTest\ESP32_Flowmeter_DEV_01`.
- Telemetry now carries `currentFlowRate` from the latest Modbus sample separately from `avgFlowRate`. The dashboard uses the latest value for live cards, trends, device tables, and per-reading history; older records fall back to `avgFlowRate`.
- The existing GSM/SIM manager was not changed as part of the interval update.
- Firmware compilation and a complete device-to-AWS publish test have not been verified in this handoff. The C: flash-source copy is outside this repository, so it is not tracked here; keep it synchronized with the repository firmware.

### Frontend

- The authenticated dashboard now shows live summary cards, a flow trend, device status, recent readings, and a device overview with search, status filtering, and card/table views.
- The page polls the device list and each device's latest reading every 10 seconds.
- The latest dashboard refresh adds four summary cards, firmware-mapped flow and volume units, updated navigation/dashboard icons, and Online/Offline status based only on reading freshness; alarm events remain separate. “Total Flow Today” sums same-day telemetry deltas using the organization timezone, refreshes hourly, and is shown as unavailable when records are incomplete or units differ.
- The trend is built from up to 60 readings held in browser memory. It is not a historical backend chart and resets when the page is reloaded.
- The Flowmeters page, single-device Analytics page, and Reports page are wired to authorized API data. History is on-demand, bounded to one device and at most seven days; CSV and browser print/PDF exports include only API results.
- SuperAdmin-only Device Management and organization display preferences are deployed to dev. User Management is available to SuperAdmins and to Dealers only for companies where they have an active Dealer membership.
- Dealers can create EndUsers, update their active state, and assign devices registered to that company. Dealer device/history access is company-wide; EndUsers have read-only access to assigned devices. Dealers cannot create companies/devices or change roles.
- A device registry entry does not provision its AWS IoT Thing or unique certificate; that remains a separate reviewed provisioning step. User invitations are sent through Cognito email.
- Backend tests cover authorization before database access, tenant/device boundaries, Dealer company scoping, EndUser provisioning and assignments, SuperAdmin protection, public-field filtering, organization/device/user provisioning and editing, and preference validation. All 30 backend tests pass.
- The Dealer permission changes, authenticated company-discovery route, Cognito group-read permission, and dashboard UI are deployed to dev. Local dashboard work adds connection-type, signal-strength, and latest-flow indicators; the production telemetry pipeline needs the matching firmware and IoT Rule update before devices can report those fields.

### Backend and AWS

- The isolated Terraform stack is deployed to `dev`. It includes Cognito authentication, an API Gateway HTTP API/JWT authorizer, a Java Lambda API, DynamoDB device/membership/telemetry/alarm tables, IoT rules, Firehose/S3 archive delivery, and the private S3/CloudFront dashboard. The updated per-device storage routing, firmware support, and API MQTT-setting delivery are code changes only and still need a reviewed Terraform apply and firmware rollout.
- The API provides authenticated, tenant-scoped reads:
  - `GET /v1/devices`
  - `GET /v1/devices/{deviceId}/latest`
  - `GET /v1/devices/{deviceId}/telemetry`
  - `GET /v1/devices/{deviceId}/alarms`
- The dev API includes SuperAdmin-only organization, device registry, and organization preference routes; user/membership routes allow SuperAdmins or Dealers with an active Dealer membership in the selected company. `GET /v1/companies` returns only the signed-in user's active company memberships.
- Device access is checked against the signed-in Cognito user and active company membership. Dealer memberships can access that company's devices; EndUser memberships are constrained by device assignments. Telemetry and alarm history are bounded to the recent 90-day window; archived S3 history is not available through the API.
- Terraform plans and applies for the dashboard were limited to expected S3 object updates. The production dashboard JavaScript and stylesheet were fetched successfully from CloudFront.

## Immediate next steps

1. Sign in with Dealer and EndUser Cognito accounts and verify company-scoped user management, assigned-device access, and cross-company denial against dev.
2. Sign in with a SuperAdmin account and verify device edits, user invitations/assignments/deactivation, and preference persistence against dev.
3. Verify tenant isolation and inactive-device/user denial with real Cognito accounts before granting access to customers.
5. Verify end-to-end telemetry: ESP32 SIM/GPRS connection -> AWS IoT publish -> IoT Rule/DynamoDB -> API latest endpoint -> dashboard refresh. Check device certificates, Thing/client ID, AWS IoT endpoint/region, topic, and policy if the readings do not arrive.
6. Build and flash the intended firmware source, then verify actual 10-second readings and cellular/AWS connectivity with device logs. Keep the untracked C: flash-source copy synchronized with the repository firmware.
7. Run an end-to-end pilot and inspect AWS costs before increasing device count.

## Backend and frontend work still pending

- Archived-history API, audit records, broader reporting, and secure automated IoT Thing/certificate provisioning are not implemented.
- Archived S3 history retrieval, reports/exports, audit records, and remote device settings/commands are not implemented.
- Failure-queue replay, complete alarm operations, and operational alerts/metrics still need implementation and testing.
- Analytics and reports currently show per-device history only (up to seven days); company-wide/monthly aggregation is unavailable. The new administration pages are local-only until deployed and verified against dev. Remote device commands and other unsupported operations are not exposed in the UI.
- The chart is only an in-browser live-session trend. Persistent/history charts require a history API integration and clear retention/pagination behavior.
- Add and run backend unit/integration tests, including malformed telemetry, bounded history, authentication failures, and cross-company/device access-denial cases.
- Add CloudWatch failure alarms and AWS Budget notifications. No alert resources have been added: no notification email was provided, and the proposed $0.25-$0.30 monthly threshold is likely too low to represent total AWS spend; confirm a realistic threshold and recipient before configuring notifications.

## Production-readiness work still pending

- Recalculate costs: the 10-second telemetry cadence creates roughly six times the ingest/storage writes of a one-minute cadence, while existing cost estimates use one-minute summaries. Dashboard polling also makes API traffic grow with the number of devices and signed-in users.
- Configure and verify a dedicated encrypted, versioned, locked remote Terraform state backend for production. Keep dev and production accounts/configuration/state separate; review every production plan.
- Provision a unique IoT certificate and Thing per physical device, seed registry/membership data through a reviewed process, and test certificate revocation and tenant isolation.
- Secure local commissioning (including the setup portal), protect device credentials, and assess/enable supported secure boot, flash/NVS encryption, signed OTA, rollback, and credential-rotation protections.
- Add bounded, power-loss-safe store-and-forward/retry behavior and test network loss/reconnect, duplicates, delayed messages, failed IoT Rule actions, and recovery. Current failed telemetry is not guaranteed to survive power loss or be acknowledged as delivered by the IoT Rule.
- Verify backups/restore, rollback, CloudWatch alarms/log retention, AWS budgets, incident response, and required MFA/security controls.
- Complete the 1-2 device pilot for at least one week, then scale gradually and compare actual usage against the budget. Do not launch to customers until all acceptance gates in [PRODUCTION_PLAN.md](./PRODUCTION_PLAN.md) pass.

## Important deployment note

The dev Terraform configuration has a development-only legacy telemetry bridge for the `ESP32_Flowmeter` client/topic. It is not a production ingestion path and only works when the device endpoint, account, region, certificate, and policy match this dev stack. See [terraform/production/README.md](../terraform/production/README.md) before provisioning devices.

Dashboard UI commits `fe0e781` and `07a1f87` are pushed to `Aggavant-2` and deployed to the dev CloudFront site. The latest deployment updated only the `production-app.js` and `style.css` S3 objects; no infrastructure resources were added or destroyed. This remains a dev deployment, not a production-ready release.
