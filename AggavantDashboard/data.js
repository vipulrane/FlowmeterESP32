window.AGGAVANT_DUMMY_DATA = {
  companies: {
    "ABC Manufacturing": {
      displayName: "ABC Manufacturing Pvt Ltd",
      profile: { name: "Ramesh Kumar", role: "Admin", initials: "RK" },
      devices: [
        { id: "FM-1001", name: "Main Inlet Flowmeter", company: "ABC Manufacturing", plant: "Plant 1", flow: 62.5, total: "12,450", status: "Online", seen: "13 Dec, 04:14 PM" },
        { id: "FM-1003", name: "Effluent Discharge", company: "ABC Manufacturing", plant: "Plant 1", flow: 0, total: "5,230", status: "Offline", seen: "13 Dec, 03:50 PM" },
        { id: "FM-1005", name: "Storage Tank Outlet", company: "ABC Manufacturing", plant: "Plant 2", flow: 52.1, total: "10,520", status: "Online", seen: "13 Dec, 04:10 PM" }
      ],
      users: [
        { name: "Ramesh Kumar", email: "ramesh.kumar@abc.com", role: "Admin", devices: "All Devices", status: "Active", last: "13 Dec, 03:40 PM", initials: "RK" },
        { name: "Sneha Joshi", email: "sneha.joshi@abc.com", role: "User", devices: "FM-1001", status: "Active", last: "13 Dec, 02:20 PM", initials: "SJ" },
        { name: "Priya Sharma", email: "priya.sharma@abc.com", role: "Admin", devices: "FM-1005", status: "Inactive", last: "10 Dec, 06:30 PM", initials: "PS" }
      ],
      activities: [
        ["FM-1001 – Flow updated", "13 Dec 2026, 04:14 PM", ""],
        ["FM-1003 – Low Flow Alert", "13 Dec 2026, 04:10 PM", "orange"],
        ["FM-1005 – Device Online", "13 Dec 2026, 03:58 PM", ""]
      ],
      dashboardStats: [
        { icon: "▣", label: "Total Flowmeters ›", value: "24", change: "↑ +1 vs last month" },
        { icon: "✓", label: "Active Flowmeters ›", value: "22", change: "↑ 91.7%", color: "green" },
        { icon: "!", label: "Offline Flowmeters ›", value: "2", change: "↓ 8.3%", color: "red" },
        { icon: "♦", label: "Total Flow Today", value: "1,245", unit: "m³", change: "↑ +12%", color: "cyan" },
        { icon: "▦", label: "Monthly Consumption", value: "36,780", unit: "m³", change: "↑ +8%", color: "purple" },
        { icon: "◉", label: "Average Flow Rate", value: "52.3", unit: "m³/h", change: "↑ +5%", color: "teal" }
      ],
      deviceStats: [
        { icon: "▣", label: "Total Devices", value: "24", change: "Across this company" },
        { icon: "✓", label: "Online Devices", value: "22", change: "↑ 91.7%", color: "green" },
        { icon: "!", label: "Offline Devices", value: "2", change: "Needs attention", color: "red" },
        { icon: "⌁", label: "Connectivity", value: "95.8", unit: "%", change: "↑ 2.4%", color: "cyan" }
      ],
      reportStats: [
        { icon: "♦", label: "Total Flow", value: "24,860", unit: "m³", change: "↑ +12%", color: "cyan" },
        { icon: "◉", label: "Avg Flow Rate", value: "52.3", unit: "m³/h", change: "↑ +8%", color: "teal" },
        { icon: "▦", label: "Monthly Consumption", value: "36,780", unit: "m³", change: "↑ +8%" }
      ],
      userStats: [
        { icon: "♙", label: "Total Users", value: "12", change: "In this company" },
        { icon: "✓", label: "Active Users", value: "10", change: "Currently active", color: "green" },
        { icon: "Ⅱ", label: "Inactive Users", value: "2", change: "No recent activity", color: "red" }
      ],
      statusSummary: { total: 24, online: 22, offline: 2, warning: 0 },
      totalDevices: 24,
      totalUsers: 12,
      reports: [
        { name: "ABC_Consumption_Report_Dec2026.pdf", type: "Consumption", period: "01 Dec – 31 Dec 2026", generated: "13 Dec 2026, 03:45 PM" },
        { name: "ABC_Flowmeter_Summary_Dec2026.xlsx", type: "Summary", period: "01 Dec – 31 Dec 2026", generated: "12 Dec 2026, 02:20 PM" }
      ],
      reportTrend: [45, 59, 47, 65, 76, 62, 74],
      reportConsumption: [36, 44, 34, 51, 57, 42, 55],
      trend: [48, 65, 49, 68, 81, 60, 67],
      consumption: [35, 50, 33, 52, 65, 47, 55],
      chartDates: ["07 Dec", "08 Dec", "09 Dec", "10 Dec", "11 Dec", "12 Dec", "13 Dec"],
      settings: {
        organizationName: "ABC Manufacturing Pvt Ltd",
        timeZone: "(UTC+05:30) India Standard Time",
        dateFormat: "DD/MM/YYYY",
        defaultDashboardView: "Card View",
        applicationVersion: "v1.0.0",
        lastUpdated: "13 Dec 2026, 04:00 PM",
        cloudStatus: "Demo"
      }
    },
    "XYZ Industries": {
      displayName: "XYZ Industries",
      profile: { name: "Anil Patel", role: "Admin", initials: "AP" },
      devices: [
        { id: "FM-1002", name: "Cooling Water Line", company: "XYZ Industries", plant: "Plant 2", flow: 48.7, total: "8,760", status: "Online", seen: "13 Dec, 04:12 PM" },
        { id: "FM-1004", name: "Process Water Meter", company: "XYZ Industries", plant: "Plant 3", flow: 71.2, total: "15,870", status: "Online", seen: "13 Dec, 04:14 PM" },
        { id: "FM-1006", name: "Boiler Feed Line", company: "XYZ Industries", plant: "Plant 1", flow: 38.4, total: "6,210", status: "Warning", seen: "13 Dec, 04:08 PM" }
      ],
      users: [
        { name: "Anil Patel", email: "anil.patel@xyz.com", role: "Admin", devices: "FM-1002, FM-1004", status: "Active", last: "13 Dec, 06:15 PM", initials: "AP" },
        { name: "Vikram Singh", email: "vikram.singh@xyz.com", role: "User", devices: "FM-1006", status: "Active", last: "09 Dec, 06:10 PM", initials: "VS" }
      ],
      activities: [
        ["FM-1002 – Flow updated", "13 Dec 2026, 04:12 PM", ""],
        ["FM-1006 – Connectivity Warning", "13 Dec 2026, 04:08 PM", "orange"],
        ["FM-1004 – Device Online", "13 Dec 2026, 03:58 PM", ""]
      ],
      dashboardStats: [
        { icon: "▣", label: "Total Flowmeters ›", value: "18", change: "↑ +2 vs last month" },
        { icon: "✓", label: "Active Flowmeters ›", value: "16", change: "↑ 88.9%", color: "green" },
        { icon: "!", label: "Offline Flowmeters ›", value: "2", change: "↓ 11.1%", color: "red" },
        { icon: "♦", label: "Total Flow Today", value: "980", unit: "m³", change: "↑ +9%", color: "cyan" },
        { icon: "▦", label: "Monthly Consumption", value: "28,430", unit: "m³", change: "↑ +6%", color: "purple" },
        { icon: "◉", label: "Average Flow Rate", value: "46.8", unit: "m³/h", change: "↑ +3%", color: "teal" }
      ],
      deviceStats: [
        { icon: "▣", label: "Total Devices", value: "18", change: "Across this company" },
        { icon: "✓", label: "Online Devices", value: "15", change: "↑ 83.3%", color: "green" },
        { icon: "!", label: "Offline Devices", value: "2", change: "Needs attention", color: "red" },
        { icon: "⌁", label: "Connectivity", value: "93.8", unit: "%", change: "↑ 1.8%", color: "cyan" }
      ],
      reportStats: [
        { icon: "♦", label: "Total Flow", value: "19,640", unit: "m³", change: "↑ +9%", color: "cyan" },
        { icon: "◉", label: "Avg Flow Rate", value: "46.8", unit: "m³/h", change: "↑ +3%", color: "teal" },
        { icon: "▦", label: "Monthly Consumption", value: "28,430", unit: "m³", change: "↑ +6%" }
      ],
      userStats: [
        { icon: "♙", label: "Total Users", value: "8", change: "In this company" },
        { icon: "✓", label: "Active Users", value: "7", change: "Currently active", color: "green" },
        { icon: "Ⅱ", label: "Inactive Users", value: "1", change: "No recent activity", color: "red" }
      ],
      statusSummary: { total: 18, online: 15, offline: 2, warning: 1 },
      totalDevices: 18,
      totalUsers: 8,
      reports: [
        { name: "XYZ_Consumption_Report_Dec2026.pdf", type: "Consumption", period: "01 Dec – 31 Dec 2026", generated: "13 Dec 2026, 03:35 PM" },
        { name: "XYZ_Flowmeter_Summary_Dec2026.xlsx", type: "Summary", period: "01 Dec – 31 Dec 2026", generated: "12 Dec 2026, 02:10 PM" }
      ],
      reportTrend: [41, 52, 46, 61, 70, 56, 68],
      reportConsumption: [31, 39, 36, 46, 52, 41, 49],
      trend: [42, 58, 46, 62, 74, 56, 69],
      consumption: [32, 44, 37, 48, 57, 43, 53],
      chartDates: ["07 Dec", "08 Dec", "09 Dec", "10 Dec", "11 Dec", "12 Dec", "13 Dec"],
      settings: {
        organizationName: "XYZ Industries",
        timeZone: "(UTC+05:30) India Standard Time",
        dateFormat: "DD/MM/YYYY",
        defaultDashboardView: "Card View",
        applicationVersion: "v1.0.0",
        lastUpdated: "13 Dec 2026, 04:00 PM",
        cloudStatus: "Demo"
      }
    }
  }
};
