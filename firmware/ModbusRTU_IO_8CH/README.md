# Modbus RTU Analog Input 8CH firmware

Standalone ESP32 firmware for the Waveshare Modbus RTU Analog Input 8CH and the
flowmeter already used by the FlowmeterESP32 project. This ESP32 polls the
Waveshare module on a separate RS-485 bus; the existing FlowmeterESP32 remains
the only Modbus master on the flowmeter's RS-485 bus.

## Features

- Reads all 8 analog channels from the Waveshare module (FC04).
- Reports AI8's measured 4-20 mA loop current in microamps; it does not infer a
  flow rate from that current.
- Publishes AI8 current telemetry to the Varana cloud device over Wi-Fi and AWS IoT.
- Lets the operator configure an analog channel range and module address over USB serial.
- Uses software Modbus CRC16; no Modbus library is required.

## Pin configuration

Use one half-duplex RS-485 transceiver on the ESP32 UART2 pins:

| ESP32-SIM7670 / ESP32 pin | Function |
|---|---|
| IO16 / GPIO16 | RS-485 converter DI |
| IO15 / GPIO15 | RS-485 converter RO |
| IO41 / GPIO41 | RS-485 converter DE and RE |
| 5V | RS-485 converter VCC |
| GND | RS-485 converter GND |

Change the pin definitions in `Config.h` if your board wiring differs. DE and
RE are both GPIO41 in the current wiring.

Do not connect the ESP32's 3.3 V serial pins directly to RS-485 A/B. Use an
industrial RS-485 transceiver or board shield.

## Separate RS-485 buses

Connect the new ESP32-SIM7670's RS-485 converter only to the Waveshare module:

| Bus signal | Connection |
|---|---|
| Converter A | Waveshare `485 A+` |
| Converter B | Waveshare `485 B-` |
| Converter GND | Common reference as required by the installation |

Keep the old FlowmeterESP32 controller connected only to the flowmeter's separate
RS-485 bus. Do not join the two A/B buses. This prevents two Modbus masters from
polling the same bus. The Waveshare module is saved as slave ID 2; it uses
9600 baud, 8N1.

The flowmeter enclosure is marked 220 VAC. Have a qualified person make the
RS-485 connection with power isolated; do not touch exposed mains terminals.

## Analog signal and module power

- Power the Waveshare analog module from a separate 7–36 V DC supply, with
  positive to `7~36V` and negative to module `GND`.
- Connect the flowmeter's documented 4–20 mA output positive/return to `AI8+`
  and `AI8-` respectively. Verify terminal labels and polarity from the meter
  documentation.
- With all power isolated, ensure AI8's current-mode jumper is fitted; then
  configure AI8 to range `3` using the serial command.
- Keep the flowmeter and analog input wiring separate from exposed mains wiring.

## Waveshare module address

The Waveshare module is configured as ID 2. This firmware polls slave ID 2 by
default and migrates an older saved local address of 1 to 2 on startup. The
firmware now communicates only with the analog module. Do not reconnect the
flowmeter A/B wires to this bus.

## AI8 current display

The firmware reports the Waveshare module's raw AI8 current in microamps (uA),
matching the Arduino Serial Monitor reading. It does not convert the current to
flow because the flowmeter's output remains at 4.00 mA while its displayed flow
changes. The dashboard telemetry field is `ai8CurrentUa`.

## Cloud telemetry

The dev AWS IoT Thing and dashboard device are registered as
`MODBUS-RTU-IO-8CH` under company `Warana`. The publisher sends a sample every
10 seconds to AWS IoT Basic Ingest, using `ai8CurrentUa` in microamps and
`signalDbm` for the Wi-Fi signal-strength indicator. The dashboard displays
that raw current; it does not infer flow.

The local `DeviceSecrets.h` contains the Thing certificate and private key and
is ignored by Git. Do not commit or share it. The firmware connects over Wi-Fi;
enter credentials in Serial Monitor at 115200 baud:

```text
WIFISSID <your SSID>
WIFIPASS <your password>
WIFICONNECT
WIFISTATUS
```

SSID and password are stored in ESP32 NVS and are not printed by the firmware.
The cloud dashboard will show a reading after the Terraform ingestion rule
change is applied and the device is online.

## USB serial commands

Open Serial Monitor at 115200 baud and send:

```text
STATUS
POLL
WIFISSID <ssid>
WIFIPASS <password>
WIFICONNECT
WIFISTATUS
SETIOID 2
AI1 3
AI8 3
```

For the analog module, range `3` is 4–20 mA. `SETIOID` should only be used while
the module is the only device at its current ID on the bus.

## Wiring diagram

- [Wiring diagram SVG](/E:/Aggavant/Projects/FlowmeterESP32/firmware/ModbusRTU_IO_8CH/WiringDiagram.svg)
- [Printable HTML wrapper](/E:/Aggavant/Projects/FlowmeterESP32/firmware/ModbusRTU_IO_8CH/WiringDiagram.html)
