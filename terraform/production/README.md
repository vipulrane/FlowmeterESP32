# Aggavant production stack (isolated)

This is a new Terraform root. It does not import, rename, or modify resources managed by `../` and its existing local state. Keep the existing lab stack separate.

## What this stack creates

- Cognito User Pool SRP sign-in (public SPA client; Hosted UI available for account recovery; no Identity Pool or guest role)
- API Gateway HTTP API with a Cognito JWT authorizer and request throttling
- Java 17 Lambda API for tenant-scoped device/history reads, SuperAdmin provisioning, and company-scoped Dealer user management
- Separate company, organization-preferences, device registry, membership, summary, and alarm DynamoDB tables
- AWS IoT Basic Ingest rules for 10-second telemetry readings and immediate alarms
- Per-flowmeter DynamoDB and S3 archival controls. New and existing devices default to both enabled; S3 archival requires DynamoDB storage.
- Firmware routes summaries to the existing DynamoDB-only or DynamoDB-plus-Firehose Basic Ingest rule based on retained device settings. DynamoDB summaries expire after about 90 days; enabled S3 summaries are buffered to S3 by Firehose on its existing schedule (up to about 15 minutes). Alarm records keep their existing DynamoDB handling.
- Private S3 dashboard origin and CloudFront distribution
- Private, versioned S3 firmware bucket and AWS IoT Jobs-based OTA delivery for the ESP32 fleet

The existing production resources are deliberately not referenced. Do not initialize this root against the old local state.

## Before deployment

1. Create a dedicated, encrypted, versioned S3 bucket for Terraform state in the intended account. Restrict its bucket policy to named deployment roles. State locking uses S3 lockfiles.
2. Copy `backend.hcl.example` to `backend.hcl`, enter the actual state bucket and an environment-specific key, and keep that file private.
3. Copy `terraform.tfvars.example` to `terraform.tfvars`. Verify the 12-digit account ID, unique Cognito domain prefix, environment, dashboard callback URLs, and allowed dashboard origins.
4. Build the Lambda artifact from the repository root with `mvn -f backend/pom.xml clean package`. Build the dashboard Cognito SRP bundle with `cd tools/dashboard-auth`, `npm ci`, and `npm run build`; this generates `AggavantDashboard/cognito-auth.js`, which is deployed with the dashboard assets. The generated `backend/target/flowmeter-api.jar` is ignored by Git.
5. Run `terraform init -backend-config=backend.hcl`, `terraform fmt -check -recursive`, `terraform validate`, and `terraform plan`. Review the account, costs, and all changes. This update keeps the existing Firehose stream, removes the delayed-archive index and scheduled Lambda, and adds a DynamoDB-only ingestion rule plus API permission for retained device-setting messages. Confirm the archive bucket and stored data are not being destroyed, and reject any unexpected destroys. Do not apply to production until all production acceptance gates in `docs/PRODUCTION_PLAN.md` pass.

For a first dev deployment, localhost callback/origin values are provided. After the first plan/apply yields a CloudFront URL, update both callback/logout URLs and `dashboard_origins` to that exact HTTPS origin, then review and apply the follow-up plan.

## Device provisioning and data schema

- Provision one AWS IoT Thing per physical meter; its Thing name/client ID must match the immutable `deviceId` stored in the registry.
- Attach the Thing-bound certificate and the output `iot_meter_policy_name`. Do not reuse certificates across devices.
- Set a unique `SETUP_AP_PASSWORD` in each device's private `Secrets.h` before building firmware. The setup hotspot will not start if this password is missing or is outside the 8-63 character range. The local configuration server still needs authenticated commissioning controls before production use.
- Publish telemetry every 10 seconds to the topic selected by the device's retained storage settings: `iot_basic_ingest_topic` stores summaries in DynamoDB and sends them to Firehose/S3, while `iot_basic_ingest_dynamo_topic` stores them only in DynamoDB. Publish alarm events to `iot_basic_ingest_alarm_topic`.
- The API sends a retained settings message to `esp32/flowmeter/settings/<deviceId>` when a storage toggle changes. Updated firmware persists the settings in NVS and routes new summaries accordingly; firmware must be flashed before relying on the controls. Settings received while a device is offline take effect after it reconnects. DynamoDB's TTL removes summaries after approximately 90 days; enabled S3 delivery continues through the existing buffered Firehose path, not after 90 days. Archived-history reads are not currently exposed by the API.
- Summary records use `eventTimeMs`, `currentFlowRate`, `avgFlowRate`, `minFlowRate`, `maxFlowRate`, `totalizer`, `totalizerDelta`, `avgVelocity`, `flowUnit`, `volumeUnit`, `epdAlarm`, `excitationAlarm`, `alarmCount`, `sampleCount`, `sequence`, `dataQuality`, `networkType`, and `signalDbm`. `currentFlowRate` is the latest Modbus reading at publication time; `avgFlowRate` remains the average of readings buffered in that summary. `networkType` is `wifi`, `cellular`, or `unknown`; `signalDbm` is the latest link RSSI in dBm, with `-127` meaning unavailable. Update and flash the firmware before relying on current flow, connection type, or signal indicators. The IoT Rule takes the trusted `deviceId` from the attached Thing's MQTT client ID, not the payload.
- Seed the registry and memberships through a reviewed administrative provisioning process. Membership partition key `userId` is the Cognito `sub`; sort key is `companyId`. Set `assignedDeviceIds` to a DynamoDB string set/list for limited device scope; omit it only for company-wide membership.
- Organization, device registry, and preference administration routes require the signed Cognito `SuperAdmin` group claim. SuperAdmins can create organizations, device registry records, Cognito Dealer/EndUser accounts and memberships, deactivate devices/users without deleting history, and save organization timezone/locale preferences.
- SuperAdmins can upload or replace a separate PNG, JPEG, or WebP logo (up to 2 MB) for each organization from Device Management. The logo is stored in the private dashboard bucket and shown in that organization's user header; users without a logo see the organization name instead. Uploading a logo for an organization represented only by legacy device records creates its company directory entry.
- SuperAdmins can select a previously uploaded firmware image or upload a new one and schedule it for one or more active flowmeters from the Firmware Update menu. Firmware catalogs and versions are scoped to the selected company; images use numeric `X.Y.Z` versions and are stored as `firmware/<companyId>/<version>.bin`. Uploading an existing version replaces that company's current image, while S3 versioning retains its prior object version. Legacy images stored at the old global `firmware/<version>.bin` path remain in S3 but are not shown in company catalogs; re-upload them for each company that needs them. The dashboard creates one AWS IoT Job per device and waits for that device's job to finish before starting the next, following the selected flowmeters' table order. Device-management controls stay locked during the sequence; after a failed or timed-out device update, choose whether to continue with the remaining flowmeters or stop. Images are limited to 1,900,000 bytes, privately stored in S3, downloaded with a time-limited signed URL, and SHA-256 verified by the device. Existing meters require one USB flash of OTA-enabled firmware before their first wireless update; see [firmware OTA instructions](../../firmware/README.md). AWS IoT Things and certificates must already exist and match the registered device IDs.
- Dealer user-management routes require both the signed Cognito `Dealer` group claim and an active Dealer membership for the requested company. Dealers can create EndUsers, manage their active state and device assignments, and view that company's registered devices. They cannot create companies/devices or promote users. EndUsers have read-only access to assigned devices.
- Flowmeter register commands are available from each device's **Change parameters** action in Device Management. SuperAdmins and active company Dealers can write FC16 settings; authorized EndUsers can read registers only. Device administration actions remain SuperAdmin-only. Commands are non-retained, correlated with a firmware acknowledgement, and expire from the command-status DynamoDB table after seven days. The firmware must support request IDs and the `read_parameters` command before these controls can be used.
- Existing companies can be discovered from the company directory and device registry. A device registry record does not create an AWS IoT Thing or certificate; provision those separately before connecting hardware.

### Development-only legacy telemetry bridge

When `environment` is `dev`, the meter policy additionally permits the attached Thing to publish to the legacy `esp32/flowmeter/data` topic. A dev-only IoT Rule, filtered to client ID `ESP32_Flowmeter`, maps each legacy raw reading into the summaries table and buffered S3 archive path. The Thing name from the MQTT client ID supplies `deviceId`; the payload's `deviceId` is not trusted.

This bridge represents each reading as a single-sample record (`currentFlowRate`, `avgFlowRate`, `minFlowRate`, and `maxFlowRate` are the same value; `totalizerDelta` is zero). It does not recreate minute aggregates or historical deltas. It only works if the existing firmware's AWS IoT endpoint is for this same account and region, and the certificate is active with the dev policy attached. The bridge is disabled outside `dev`; do not use it as a production ingestion path.

## API readiness limitations

The API exposes authorized company/device lists, latest summaries, bounded recent (90-day) history/alarms, SuperAdmin administration, company-scoped Dealer user management, and correlated flowmeter register read/write commands. Dashboard analytics/reports are currently on-demand per-device views bounded to seven days. Archived S3 history retrieval, audit records, comprehensive operational alerts, and other remote device commands are not implemented; history older than the recent window remains unavailable. The reviewed Dealer permission changes are deployed to `dev`; production use remains blocked until the remaining production acceptance gates are implemented and tested.
