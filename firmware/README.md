# Flowmeter firmware OTA

The firmware uses AWS IoT Jobs to receive updates and reports each device's job
status. Images are uploaded to a private S3 bucket, downloaded over HTTPS, and
checked against the SHA-256 digest in the job document before writing to the
inactive ESP32 application partition.

## One-time setup for existing meters

Devices without an OTA updater need one USB flash first. For every device whose
identity is still compiled into its current app, use a migration build with
`FLOWMETER_MIGRATE_COMPILED_IDENTITY` set to `1` and that device's own
`Secrets.h`; its first boot copies the Thing name, certificate, private key, and
setup-hotspot password into persistent NVS. Already OTA-enabled devices can
receive their matching migration build as an individually targeted job; never
batch one device's migration build to other devices. Give the migration build a
version newer than the firmware currently running on its target. After all
devices are migrated, build the shared generic release with a subsequent
version. Use the same board/core settings as the existing firmware, a 4 MB flash
layout, and an OTA-capable partition scheme such as **Minimal SPIFFS (1.9 MB
APP with OTA/128 KB SPIFFS)**. Do not use a single-app partition scheme. The
updater accepts images up to 1,900,000 bytes; `Update.begin()` also checks the
actual inactive partition size.

Keep the device Thing name identical to its registered device ID and attach the
Terraform-managed meter policy. A meter without its AWS IoT Thing and certificate
cannot receive a firmware job.

After migration or replacement, generic release builds keep both
`FLOWMETER_MIGRATE_COMPILED_IDENTITY` and
`FLOWMETER_REPLACE_COMPILED_IDENTITY` at `0` and contain no per-device
credentials. The device reads its identity from NVS, which is not overwritten by
OTA or the firmware's settings reset. NVS is not encrypted by default; physical
flash access can expose stored credentials.

## Replacing an already-migrated device identity

AWS IoT Thing names cannot be renamed in place. Create and configure the new
Thing, certificate, policy, and any corresponding backend device record first.
For a physically accessible meter, back up its local `Secrets.h`, put the new
Thing name and matching credentials there, set
`FLOWMETER_REPLACE_COMPILED_IDENTITY` to `1`, and keep
`FLOWMETER_MIGRATE_COMPILED_IDENTITY` at `0`. Flash that credential-bearing
image over USB to this single device only. On boot it replaces the stored
identity in NVS; it does not rewrite it again if the compiled identity already
matches. Verify the new Thing connects and reports telemetry, then set the
replacement flag back to `0` and build/install the generic firmware. Never
upload or batch the replacement image through OTA.

## Publishing an update

1. Set `FLOWMETER_FIRMWARE_VERSION` in `FlowmeterESP32/Config.h` to the new
   numeric `X.Y.Z` version, for example `1.1.1`. Build one generic image for
   the supported hardware/partition configuration.
2. Build the sketch and select its application `.bin` file (not the bootloader
   or partition-table binary).
3. In the dashboard, open **Firmware Update** and choose the organization.
   Select a previously uploaded firmware image, or enter its version and choose
   a new `.bin` image. Images are stored under the organization's S3 prefix as
   `firmware/<companyId>/<version>.bin`; uploading a version again replaces the
   current image for that company only. Select all compatible, already
   provisioned flowmeters in that company and schedule the update; the same
   generic image is applied to each device sequentially. Legacy images stored at
   the former global path are not shown in company catalogs and must be uploaded
   again for each company.
4. Monitor each device's AWS IoT Job status. Keep devices powered and online
   during the update. Cellular downloads use the SIM's data plan and can take
   longer than Wi-Fi.

Job download URLs expire after seven days. If a target remains offline beyond
that, create a new job. A device only reports success after the new firmware
boots, connects to AWS IoT, and confirms the job. The firmware attempts to
return to the previous OTA partition after repeated failed boots or if it
cannot confirm the new image within 15 minutes.

## First-time Wi-Fi provisioning

For a first-time device setup, set `FLOWMETER_FACTORY_WIFI_SSID` and
`FLOWMETER_FACTORY_WIFI_PASSWORD` in the local, ignored `FlowmeterESP32/Secrets.h`,
and set `FLOWMETER_SEED_FACTORY_WIFI` to `1` for the one-time setup build.
Replace the fallback values in that file with quoted values, for example:

```cpp
#define FLOWMETER_FACTORY_WIFI_SSID "YOUR_PLANT_WIFI_NAME"
#define FLOWMETER_FACTORY_WIFI_PASSWORD "YOUR_PLANT_WIFI_PASSWORD"
```

The firmware copies these values into NVS on the first boot when no Wi-Fi
profile has been saved. The device then attempts SIM/GPRS first and uses the
saved Wi-Fi profile if cellular is unavailable. NVS survives OTA updates.
For Thing replacement, set both `FLOWMETER_REPLACE_COMPILED_IDENTITY` and
`FLOWMETER_SEED_FACTORY_WIFI` to `1` in the one-device USB build; that also
replaces saved Wi-Fi profiles. Keep the seed flag at `0` for every generic OTA
build, and return it to `0` after the one-time setup.

These are compile-time credentials: the generated firmware image contains them.
For the least exposure, use the seed build as a USB first flash, then set the
seed flag back to `0` before building shared OTA releases. Keep any image
containing the plant password private to devices allowed on that network; do
not commit `Secrets.h` or distribute that image to unrelated plants. For a
device already provisioned with a different Wi-Fi profile, the seed values do
not overwrite NVS. A device with no network connection cannot receive an OTA
job; use USB or the local setup hotspot for initial provisioning. Wi-Fi
passwords are stored in ESP32 NVS, which is not encrypted by this firmware.
