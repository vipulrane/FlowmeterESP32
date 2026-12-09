#include "Dashboard.h"

const char* getDashboardHtml()
{
    return R"rawliteral(

<!DOCTYPE html>

<html>

<head>

<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">

<title>Flowmeter Dashboard</title>

<style>

*{
    margin:0;
    padding:0;
    box-sizing:border-box;
    font-family:Arial,sans-serif;
}

body{

    background:#F4F6F9;
    color:#1F2937;
    padding:30px;

}

.container{

    max-width:1100px;
    margin:auto;

}

.header{

    display:flex;
    justify-content:space-between;
    align-items:center;

    background:white;

    padding:25px;

    border-radius:12px;

    box-shadow:0 4px 10px rgba(0,0,0,.08);

    margin-bottom:25px;

}

.header h1{

    color:#0052CC;

}

.subtitle{

    color:#6B7280;
    margin-top:5px;

}

.status{

    color:#16A34A;
    font-weight:bold;
    font-size:18px;

}

.section-title{

    margin:25px 0 15px 0;
    font-size:22px;
    font-weight:bold;

}

.cards{

    display:grid;

    grid-template-columns:
        repeat(auto-fit,minmax(220px,1fr));

    gap:20px;

}

.card{

    background:white;

    border-radius:12px;

    padding:25px;

    box-shadow:0 4px 10px rgba(0,0,0,.08);

}

.card-title{

    color:#6B7280;
    font-size:18px;

}

.card-value{

    margin-top:20px;

    font-size:42px;

    font-weight:bold;

    color:#0052CC;

}

.card-unit{

    margin-top:8px;

    color:#6B7280;

    font-size:18px;

}

.config{

    background:white;

    margin-top:30px;

    padding:25px;

    border-radius:12px;

    box-shadow:0 4px 10px rgba(0,0,0,.08);

}

.row{

    display:flex;

    flex-wrap:wrap;

    gap:20px;

    margin-top:20px;

}

.field{

    flex:1;

    min-width:220px;

}

label{

    display:block;

    margin-bottom:8px;

    font-weight:bold;

}

select{

    width:100%;

    padding:12px;

    border-radius:8px;

    border:1px solid #D1D5DB;

    font-size:16px;

}

button{

    margin-top:25px;

    padding:14px 24px;

    background:#0052CC;

    color:white;

    border:none;

    border-radius:8px;

    font-size:16px;

    cursor:pointer;

}

button:hover{

    background:#003EA8;

}

</style>

</head>

<body>

<div class="container">

<div class="header">

<div>

<h1>FLOWMETER GATEWAY</h1>

<div class="subtitle">
Live Industrial Monitoring
</div>

</div>

<div class="status">

● ONLINE

</div>

</div>

<div class="section-title">

Live Measurements

</div>

<div class="cards">

<!-- Card 1 -->

<div class="card">

<div class="card-title">

Flow Rate

</div>

<div
class="card-value"
id="flow">

0.000

</div>

<div
class="card-unit"
id="flowunit">

m³/min

</div>

</div>

<!-- Card 2 -->

<div class="card">

<div class="card-title">

Totalizer

</div>

<div
class="card-value"
id="totalizer">

0.000

</div>

<div
class="card-unit"
id="volumeunit">

m³

</div>

</div>

<!-- Card 3 -->

<div class="card">

<div class="card-title">

Velocity

</div>

<div
class="card-value"
id="velocity">

0.000

</div>

<div
class="card-unit">

m/s

</div>

</div>

<!-- Card 4 -->

<div class="card">

<div class="card-title">

Damping

</div>

<div
class="card-value"
id="damping">

0

</div>

<div
class="card-unit">

Seconds

</div>

</div>

<!-- Card 5: Flow Rate Range -->
<div class="card">
<div class="card-title">Flow Rate Range (Reg 22/23)</div>
<div class="card-value" id="flowrange" style="font-size:32px;color:#0052CC;">0</div>
<div class="card-unit">Reg 22: <span id="reg22">0</span> | Reg 23: <span id="reg23">0</span></div>
</div>

</div>

<div class="config">

<h2>Configuration</h2>

<div class="row">

<div class="field">

<label>Flow Unit</label>

<select id="flowUnit">

<option value="0">L/h</option>
<option value="1">L/min</option>
<option value="2">L/s</option>

<option value="3">m³/h</option>
<option value="4">m³/min</option>
<option value="5">m³/s</option>

<option value="6">kg/h</option>
<option value="7">kg/min</option>
<option value="8">kg/s</option>

<option value="9">t/h</option>
<option value="10">t/min</option>
<option value="11">t/s</option>

</select>

</div>

<div class="field">

<label>Volume Unit</label>

<select id="volumeUnit">

<option value="0">0.001 L</option>
<option value="1">0.01 L</option>
<option value="2">0.1 L</option>
<option value="3">1 L</option>
<option value="4">0.001 m³</option>
<option value="5">0.01 m³</option>
<option value="6">0.1 m³</option>
<option value="7" selected>1 m³</option>
<option value="8">1 kg</option>
<option value="9">1 t</option>

</select>

</div>

<div class="field">

<label>Damping</label>

<select id="dampingValue">

<option value="0">0</option>
<option value="1">1</option>
<option value="2">2</option>
<option value="3" selected>3</option>
<option value="4">4</option>
<option value="5">5</option>
<option value="6">6</option>
<option value="7">7</option>
<option value="8">8</option>
<option value="9">9</option>
<option value="10">10</option>

</select>

</div>

</div>

<button onclick="saveConfiguration()">

Save Configuration

</button>

<button style="background:#D97706;margin-left:10px;" onclick="window.location.href='/wifi';">

📶 Switch WiFi

</button>

<div
id="saveStatus"
style="
margin-top:15px;
font-weight:bold;
color:#16A34A;
">
</div>

</div>

<script>

let initialConfigLoaded = false;

function setText(id,value)
{
    document.getElementById(id).textContent=value;
}

async function refreshData()
{
    try
    {
        const response=await fetch(
            "/api/data",
            {
                cache:"no-store"
            }
        );

        if (!response.ok) throw new Error("HTTP error " + response.status);

        const data=await response.json();

        setText("flow", Number(data.flow_rate).toFixed(3));
        setText("totalizer", Number(data.totalizer).toFixed(3));
        setText("velocity", Number(data.velocity).toFixed(3));
        setText("damping", data.damping);
        setText("flowrange", (data.flow_range !== undefined ? data.flow_range : 0).toLocaleString());
        setText("reg22", data.flow_range_high !== undefined ? data.flow_range_high : 0);
        setText("reg23", data.flow_range_low !== undefined ? data.flow_range_low : 0);

        setText("flowunit", getFlowUnit(data.flow_unit));
        setText("volumeunit", getVolumeUnit(data.volume_unit));

        const statusEl = document.querySelector(".status");
        statusEl.innerHTML = "● ONLINE";
        statusEl.style.color = "#16A34A";

        // Initialize dropdowns only on the first successful load
        if (!initialConfigLoaded)
        {
            document.getElementById("flowUnit").value = data.flow_unit;
            document.getElementById("volumeUnit").value = data.volume_unit;
            document.getElementById("dampingValue").value = data.damping;
            initialConfigLoaded = true;
        }
    }
    catch(e)
    {
        const statusEl = document.querySelector(".status");
        statusEl.innerHTML = "● OFFLINE";
        statusEl.style.color = "#DC2626";
    }
}

async function saveConfiguration()
{
    const saveStatus = document.getElementById("saveStatus");
    saveStatus.style.color = "#0052CC";
    saveStatus.innerHTML = "Saving...";

    const flowUnit=
        parseInt(document.getElementById("flowUnit").value);

    const volumeUnit=
        parseInt(document.getElementById("volumeUnit").value);

    const damping=
        parseInt(document.getElementById("dampingValue").value);

    try
    {
        const response=await fetch(
            "/api/settings",
            {
                method:"POST",

                headers:{
                    "Content-Type":"application/json"
                },

                body:JSON.stringify({
                    flow_unit:flowUnit,
                    volume_unit:volumeUnit,
                    damping:damping
                })
            }
        );

        const result = await response.json();

        if(response.ok && result.success)
        {
            saveStatus.style.color = "#16A34A";
            saveStatus.innerHTML = "✅ Configuration Saved";
            refreshData();
        }
        else
        {
            saveStatus.style.color = "#DC2626";
            saveStatus.innerHTML = "❌ " + (result.error || "Save Failed");
        }
    }
    catch(err)
    {
        saveStatus.style.color = "#DC2626";
        saveStatus.innerHTML = "❌ Network Error";
    }
}

function getFlowUnit(unit)
{
    switch(unit)
    {
        case 0: return "L/h";
        case 1: return "L/min";
        case 2: return "L/s";
        case 3: return "m³/h";
        case 4: return "m³/min";
        case 5: return "m³/s";
        case 6: return "kg/h";
        case 7: return "kg/min";
        case 8: return "kg/s";
        case 9: return "t/h";
        case 10: return "t/min";
        case 11: return "t/s";
        default: return unit;
    }
}

function getVolumeUnit(unit)
{
    switch(unit)
    {
        case 0: return "0.001 L";
        case 1: return "0.01 L";
        case 2: return "0.1 L";
        case 3: return "L";
        case 4: return "0.001 m³";
        case 5: return "0.01 m³";
        case 6: return "0.1 m³";
        case 7: return "m³";
        case 8: return "kg";
        case 9: return "t";
        default: return unit;
    }
}

refreshData();

setInterval(refreshData,1000);

</script>

</body>

</html>

)rawliteral";
}