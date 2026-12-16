# FlowmeterESP32 Setup Guide (from scratch)

This guide is for a first-time **lab/test deployment** on Windows. It covers AWS account access, Terraform, the IoT device setup that Terraform does not create, and uploading the firmware.

## Important limitations before you start

- This guide is for a lab/test deployment. The production target architecture and required security, tenant-isolation, recovery, and acceptance controls are documented in [PRODUCTION_PLAN.md](PRODUCTION_PLAN.md). Do not treat the plan as implemented until its acceptance gates have been completed.
- The current Terraform configuration enables unauthenticated Cognito identities and attaches an IoT policy to the guest role. The policy permits guest connections to IoT topics and publishing to the settings topic. Treat this as a temporary test configuration only; do not expose the dashboard publicly or use real customer/device data until access is redesigned.
- The dashboard currently has demo authentication and is not made private by creating Cognito users alone.
- The Terraform defaults set `environment = "prod"`. Always create and check `terraform.tfvars` before planning. This guide uses a fresh `dev` deployment.
- Terraform does **not** create an AWS IoT Thing, device certificate/private key, or device-specific IoT policy. Those steps are manual below.
- AWS usage can incur charges. In particular, DynamoDB point-in-time recovery is enabled for telemetry, and each telemetry message can trigger an IoT rule. Check **Billing → Bills** and configure a budget alert.

This guide is for a new Terraform state. If Terraform has already been applied in another folder or account, do not apply this guide's configuration there without first checking that folder's state and plan.

## What Terraform creates and what you must set up yourself

Terraform creates the Cognito pools and groups, IAM roles and policies, five DynamoDB tables, and an IoT rule that routes telemetry to DynamoDB.

The manual resources and values have these names in the single-device example:

| Item not created by Terraform | What to create/use |
| --- | --- |
| First AWS IoT Thing | `ESP32_Flowmeter` |
| Device IoT policy | `FlowmeterESP32TestPolicy` |
| Device certificate and private key | Auto-generate one certificate per ESP32; download its private key at creation |
| Local firmware credentials | `firmware\FlowmeterESP32\Secrets.h` |
| Amplify app | Optional; create separately in the Amplify Console |
| Cognito users | Not created by Terraform. The current dashboard does not yet use real Cognito sign-in, so creating users alone will not make its demo login secure. |

AWS account sign-in/CLI authentication, the ESP32's Wi-Fi credentials, firmware upload, and physical hardware setup are also outside Terraform.

The Cognito user pool and groups do not create user accounts. The current dashboard login/role screen is a demo, not real Cognito authentication.

## 1. Prepare the AWS account and tools

### AWS account and access

For a new account:

1. Use **Create an AWS Account** on the AWS website. Provide an email address, verify it, set the root password, enter contact/payment details, and complete phone verification.
2. Sign in once as root to finish account setup, enable MFA for root, and add a billing budget/alert. Do not create root access keys.
3. Keep in mind that a Paid account can incur charges beyond any eligible credits or free usage. Check **Billing and Cost Management → Bills** regularly.

Set up a separate deployment login:

1. In the console, open **IAM Identity Center** and enable it. Select and note its home Region.
2. Under **Users**, create a named user for deployment.
3. Under **Permission sets**, create a permission set and assign it to that user for your AWS account. Terraform must be able to create the IAM, Cognito, DynamoDB, and IoT resources in this project. For an isolated learning account, an administrator permission set is simplest; use tighter permissions for production.
4. Sign in with the Identity Center user, not the root user, for normal deployment work.

A free-tier or credit allowance is not a guarantee that every resource will be free.

The IAM Identity Center sign-in Region and the application's AWS Region are separate settings. This project uses `ap-south-1` (Mumbai) for Terraform and IoT. Use the Identity Center Region you selected when configuring AWS CLI SSO.

### Install and verify tools

Install:

- AWS CLI v2
- Terraform 1.5 or later
- Git (if cloning the project)
- Arduino IDE 2

In PowerShell, check the AWS CLI and Terraform are available:

```powershell
aws --version
terraform -version
```

### Configure AWS CLI with IAM Identity Center

Run the interactive setup:

```powershell
aws configure sso --profile flowmeter-dev
```

Enter the Identity Center start URL and Identity Center Region when prompted; select the account and permission set you assigned. Set the profile's default Region to `ap-south-1`.

Sign in and verify the account before running Terraform:

```powershell
aws sso login --profile flowmeter-dev
aws sts get-caller-identity --profile flowmeter-dev
$env:AWS_PROFILE = "flowmeter-dev"
```

Confirm the returned account is the intended test account. `$env:AWS_PROFILE` applies only to the current PowerShell window; set it again in a new window.

## 2. Configure and review Terraform

Open PowerShell in the downloaded/cloned project, then enter its Terraform folder. For example:

```powershell
cd E:\path\to\FlowmeterESP32\terraform
```

Copy the example variables file:

```powershell
Copy-Item .\terraform.tfvars.example .\terraform.tfvars
```

Edit `terraform.tfvars` and confirm the values before continuing. For a lab deployment, use values like:

```hcl
aws_region           = "ap-south-1"
project_name         = "flowmeter-lab"
environment          = "dev"
mqtt_telemetry_topic = "esp32/flowmeter/data"
retention_days       = 90
```

Choose a unique, lowercase `project_name` if those resource names already exist in your account. Do not leave `terraform.tfvars` missing: `variables.tf` defaults the environment to `prod`, even though the example file says `dev`.

Initialize, validate, and review the plan:

```powershell
terraform init
terraform validate
terraform plan
```

Before applying, verify:

- The account and Region are correct (`ap-south-1`).
- Resource names end with the intended environment, such as `-dev`, not `-prod`.
- The plan has no unexpected changes or destroys.
- You understand the guest Cognito access limitation described above.

`terraform plan` does not create resources. If anything is unexpected, stop, edit `terraform.tfvars` or the Terraform configuration, and run `terraform plan` again.

When the plan is correct, apply it:

```powershell
terraform apply
```

Review the fresh plan shown by Terraform. Type `yes` only when it is correct. Keep the Terraform folder and its `terraform.tfstate` file safe; this project uses local state, and Terraform needs that state to manage or destroy the resources. The repository's `.gitignore` excludes state and `.tfvars` files; do not add them to Git.

After a successful apply, outputs can be viewed with:

```powershell
terraform output
terraform output -raw dashboard_config_snippet
```

The endpoint can also be retrieved with AWS CLI:

```powershell
aws iot describe-endpoint --endpoint-type iot:Data-ATS --region ap-south-1 --profile flowmeter-dev
```

Copy the `endpointAddress` value. It is a hostname only; do not add `https://` or a port.

## 3. Manually provision the ESP32 in AWS IoT Core

Do these steps in the same AWS account and `ap-south-1` Region as Terraform.

### Create a device policy

Get the account ID locally:

```powershell
aws sts get-caller-identity --query Account --output text --profile flowmeter-dev
```

In **AWS IoT Core → Security → Policies → Create policy**, create a policy such as `FlowmeterESP32TestPolicy`. Replace `AWS_ACCOUNT_ID` below with the ID from the command. This policy allows the device to connect using its Thing name, publish telemetry/status, and receive settings commands:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "iot:Connect",
      "Resource": "arn:aws:iot:ap-south-1:AWS_ACCOUNT_ID:client/ESP32_Flowmeter"
    },
    {
      "Effect": "Allow",
      "Action": "iot:Publish",
      "Resource": [
        "arn:aws:iot:ap-south-1:AWS_ACCOUNT_ID:topic/esp32/flowmeter/data",
        "arn:aws:iot:ap-south-1:AWS_ACCOUNT_ID:topic/esp32/flowmeter/status"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "iot:Subscribe",
      "Resource": "arn:aws:iot:ap-south-1:AWS_ACCOUNT_ID:topicfilter/esp32/flowmeter/settings"
    },
    {
      "Effect": "Allow",
      "Action": "iot:Receive",
      "Resource": "arn:aws:iot:ap-south-1:AWS_ACCOUNT_ID:topic/esp32/flowmeter/settings"
    }
  ]
}
```

Do not use `AWSIoTFullAccess` for the device.

### Create the Thing and certificate

1. In **AWS IoT Core → All devices → Things → Create things**, choose **Create single thing**.
2. Name the Thing `ESP32_Flowmeter`. The firmware's `THINGNAME` and MQTT client ID must match this name.
3. Generate a new certificate. Download the **device certificate** (`.pem.crt`) and **private key** (`.pem.key`) before leaving the download screen. The private key is shown only once. The public key is optional.
4. Download **Amazon Root CA 1 (RSA 2048)** as well; do not substitute the ECC Root CA 3 for this firmware configuration.
5. Continue and finish the Thing wizard. If the certificate is not attached automatically, open **All devices → Things → ESP32_Flowmeter → Certificates → Actions → Attach certificate**, select it, and confirm.
6. Open **Security → Certificates**, select the new certificate, and activate it if needed. On its **Policies** tab, choose **Attach policy** and select `FlowmeterESP32TestPolicy`.
7. Verify the Thing's **Certificates** tab lists the active certificate and the certificate details show both the Thing and policy attached.

For another ESP32, create a separate Thing and certificate, and use a unique Thing/client name. The sample policy above is only for `ESP32_Flowmeter`.

## 4. Configure and upload the firmware

### Create the private credentials header

From the project root, copy the example:

```powershell
Copy-Item .\firmware\FlowmeterESP32\Secrets.h.example .\firmware\FlowmeterESP32\Secrets.h
```

Edit `firmware\FlowmeterESP32\Secrets.h` locally:

- `AWS_IOT_ENDPOINT`: the `endpointAddress` from the AWS CLI command.
- `THINGNAME`: `ESP32_Flowmeter`.
- `AWS_CERT_CA`: the complete Amazon Root CA 1 PEM contents.
- `AWS_CERT_CRT`: the complete device certificate PEM contents.
- `AWS_CERT_PRIVATE`: the complete private key PEM contents.

Keep all PEM `BEGIN` and `END` lines. If the private key's labels differ from the example, use the downloaded key's exact labels. Leave the existing MQTT topics unchanged:

- `esp32/flowmeter/data`
- `esp32/flowmeter/settings`
- `esp32/flowmeter/status`

`Secrets.h` is ignored by Git. Never commit it, the private key, or certificate files, and never paste them into chat.

### Install libraries and flash the board

The project hardware is **LILYGO TTGO T-Call V1.4**. The project README uses the Arduino IDE board profile **ESP32 Dev Module**.

1. In Arduino IDE 2, install **esp32 by Espressif Systems** from Boards Manager.
2. In Library Manager, install **ModbusMaster**, **PubSubClient**, and **ArduinoJson 7.x** (7.4.3 is suitable).
3. The current source includes `PPP.h` from the ESP32 core. The older README's `TinyGsmClient` dependency note does not match the current source; do not install unrelated libraries to work around a `PPP.h` compile error.
4. Open `firmware\FlowmeterESP32\FlowmeterESP32.ino`.
5. Select **Tools → Board → esp32 → ESP32 Dev Module**, then select the T-Call's COM port under **Tools → Port**.
6. Click **Verify**. If it compiles, click **Upload**. If upload hangs at “Connecting…”, hold the board's BOOT button until upload starts.
7. Open **Serial Monitor** at **115200 baud** and reset the board to view startup messages.

The source pin configuration is for the T-Call V1.4. For the MAX485 connection, follow the wiring diagram in [the project README](../README.md); keep GPIO 12 disconnected. Do not use this pin map with a different ESP32 board without checking and changing the hardware configuration.

## 5. Enter the home Wi-Fi details on the ESP32

Wi-Fi is provisioned through the device's setup portal; the password does not go in `Secrets.h`.

1. After boot, the ESP32 starts the `Flowmeter_Setup_AP` hotspot. It is open and has no password.
2. Connect a phone or laptop to `Flowmeter_Setup_AP`. If it warns that there is no internet, stay connected.
3. Open `http://192.168.4.1`.
4. Select a **2.4 GHz** home Wi-Fi network and enter that network's password. For a hidden network, choose the manual SSID option.
5. Fill any required test device/customer fields and select **Save & Connect Flowmeter**.
6. Check Serial Monitor for Wi-Fi and AWS IoT connection messages.

The setup hotspot remains active in this firmware. Configure it in a trusted place; anyone nearby who connects may be able to access the local setup portal.

## 6. Verify telemetry in AWS

1. In **AWS IoT Core → MQTT test client**, subscribe to `esp32/flowmeter/#`.
2. Reset the ESP32. Look for its online status and telemetry messages in the MQTT test client.
3. In **DynamoDB → Tables**, open the telemetry table name shown by `terraform output` (for the example values, `flowmeter-lab-telemetry-dev`) and inspect its items.

The IoT rule reads from `esp32/flowmeter/data` and uses the MQTT client ID as `deviceId`. The firmware publishes about once per second, so disconnect the test device when you are done to limit usage.

If the ESP32 connects but no DynamoDB item appears, verify the topic, active certificate, attached Thing and policy, and that the IoT rule is enabled.

## 7. Optional dashboard hosting

Amplify hosting is separate from Terraform and is not required to test the device-to-DynamoDB path. If you want to host the dashboard:

1. In the Amplify Console, choose **Create new app** and connect the GitHub repository and branch.
2. Keep the app root at the repository root and use its `amplify.yml`. That build file publishes the static files from `dashboard` and has no npm install/build command. If the console offers to run `npm install`, do not accept that default; the dashboard has no `package.json`.
3. If you intend to connect the dashboard to AWS, use the `dashboard_config_snippet` Terraform output as described in the README. This configuration snippet is not authentication and does not make the app private.
4. Deploy only after implementing and testing real authentication and secure data access.

The current dashboard's login and role controls are demo behavior. Do not treat an Amplify password screen, hidden URL, or demo login as individual-user authentication. Integrate and test real authentication and secure data access before making it available to selected members.

Terraform creates Cognito pools and groups, but it does not create users or make the current dashboard's demo login use Cognito.

## 8. Costs and cleanup

- Check **Billing and Cost Management → Bills** after creating resources; billing information may be delayed.
- DynamoDB on-demand billing does not mean every feature is free. The telemetry table has point-in-time recovery enabled, and IoT connections, messages, and rule actions are usage-metered.
- To remove Terraform-managed resources, use the same Terraform folder, state, AWS profile, and Region:

  ```powershell
  terraform plan -destroy
  terraform destroy
  ```

  Review the deletion plan carefully. Type `yes` only if you intend to delete those resources and any data in their tables.
- Terraform does not manage manually created IoT Things, certificates, or policies. Deactivate/delete those separately in AWS IoT Core after detaching them. An Amplify app is also separate and must be deleted in Amplify.

## Quick troubleshooting

- **Wrong Region or no endpoint shown:** select `ap-south-1`; retrieve it with `aws iot describe-endpoint --endpoint-type iot:Data-ATS --region ap-south-1 --profile flowmeter-dev`.
- **No COM port:** use a USB data cable and install the USB-UART driver for the board's chip (often CP210x or CH340).
- **Upload stuck at “Connecting…”:** hold BOOT while the IDE starts uploading.
- **No AWS IoT connection:** check the endpoint, device Thing/client name, NTP time, certificate status, and certificate-to-Thing/policy attachments. Do not share the private key while troubleshooting.
- **No home Wi-Fi in the portal:** use a 2.4 GHz network, or enter its SSID manually if hidden.
