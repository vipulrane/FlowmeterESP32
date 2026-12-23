# Flowmeter firmware OTA

The firmware uses AWS IoT Jobs to receive updates and reports each device's job
status. Images are uploaded to a private S3 bucket, downloaded over HTTPS, and
checked against the SHA-256 digest in the job document before writing to the
inactive ESP32 application partition.

## One-time setup for existing meters

The previously installed firmware does not contain an OTA updater. Flash the
OTA-enabled firmware once over USB. Use the same board/core settings as the
existing firmware, a 4 MB flash layout, and an OTA-capable partition scheme such
as **Minimal SPIFFS (1.9 MB APP with OTA/128 KB SPIFFS)**. Do not use a single-app partition
scheme. The updater accepts images up to 1,900,000 bytes; `Update.begin()` also
checks the actual inactive partition size.

Keep the device Thing name identical to its registered device ID and attach the
Terraform-managed meter policy. A meter without its AWS IoT Thing and certificate
cannot receive a firmware job.

## Publishing an update

1. Set `FLOWMETER_FIRMWARE_VERSION` in `FlowmeterESP32/Config.h` to the new
   numeric `X.Y.Z` version, for example `1.1.1`.
2. Build the sketch and select its application `.bin` file (not the bootloader
   or partition-table binary).
3. In the dashboard, open **Firmware Update** and choose the organization.
   Select a previously uploaded firmware image, or enter its version and choose
   a new `.bin` image. Images are stored under the organization's S3 prefix as
   `firmware/<companyId>/<version>.bin`; uploading a version again replaces the
   current image for that company only. Select the active flowmeters and
   schedule the update. Legacy images stored at the former global path are not
   shown in company catalogs and must be uploaded again for each company.
4. Monitor each device's AWS IoT Job status. Keep devices powered and online
   during the update. Cellular downloads use the SIM's data plan and can take
   longer than Wi-Fi.

Job download URLs expire after seven days. If a target remains offline beyond
that, create a new job. A device only reports success after the new firmware
boots, connects to AWS IoT, and confirms the job. The firmware attempts to
return to the previous OTA partition after repeated failed boots or if it
cannot confirm the new image within 15 minutes.
