"""NetPulse collector.

Reads per-process TCP byte counters on Windows through the IP Helper API
(GetExtendedTcpTable + Get/SetPerTcpConnectionEStats) and per-process UDP
bytes from a real-time ETW session of Microsoft-Windows-Kernel-Network.
Prints one JSON line per sampling tick on stdout.

TCP needs no administrator rights. The kernel ETW session for UDP needs
administrator rights; without them the collector says so and UDP stays empty.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import struct
import subprocess
import sys
import threading
import time
import traceback
from ctypes import POINTER, Structure, byref, c_ubyte, c_ulonglong, c_void_p
from ctypes import wintypes

try:
    import psutil
except Exception:  # pragma: no cover - psutil is optional
    psutil = None

AF_INET = 2
AF_INET6 = 23
TCP_TABLE_OWNER_PID_ALL = 5
TCP_STATE_LISTEN = 2
TCP_ESTATS_TYPE_DATA = 1
NO_ERROR = 0
ERROR_INSUFFICIENT_BUFFER = 122
ROD_SIZE = 96  # exact size expected by GetPerTcpConnectionEStats (Windows 10/11)
GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
MAX_INTERFACE_NAME_LEN = 256
MAXLEN_IF_ADDR = 32
CREATE_NO_WINDOW = 0x08000000
PING_TIMEOUT_MS = 900

DWORD = wintypes.DWORD
ULONG = wintypes.ULONG


class MIB_TCPROW_OWNER_PID(Structure):
    _fields_ = [
        ("dwState", DWORD),
        ("dwLocalAddr", DWORD),
        ("dwLocalPort", DWORD),
        ("dwRemoteAddr", DWORD),
        ("dwRemotePort", DWORD),
        ("dwOwningPid", DWORD),
    ]


class MIB_TCP6ROW_OWNER_PID(Structure):
    _fields_ = [
        ("ucLocalAddr", c_ubyte * 16),
        ("dwLocalScopeId", DWORD),
        ("dwLocalPort", DWORD),
        ("ucRemoteAddr", c_ubyte * 16),
        ("dwRemoteScopeId", DWORD),
        ("dwRemotePort", DWORD),
        ("dwState", DWORD),
        ("dwOwningPid", DWORD),
    ]


class MIB_TCPROW(Structure):
    _fields_ = [
        ("dwState", DWORD),
        ("dwLocalAddr", DWORD),
        ("dwLocalPort", DWORD),
        ("dwRemoteAddr", DWORD),
        ("dwRemotePort", DWORD),
    ]


class MIB_TCP6ROW(Structure):
    _fields_ = [
        ("ucLocalAddr", c_ubyte * 16),
        ("dwLocalScopeId", DWORD),
        ("dwLocalPort", DWORD),
        ("ucRemoteAddr", c_ubyte * 16),
        ("dwRemoteScopeId", DWORD),
        ("dwRemotePort", DWORD),
    ]


class GUID(Structure):
    _fields_ = [
        ("Data1", DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", c_ubyte * 8),
    ]


class MIB_IF_ROW2(Structure):
    """One interface row of GetIfTable2: 64-bit counters, type and flags."""

    _fields_ = [
        ("InterfaceLuid", c_ulonglong),
        ("InterfaceIndex", DWORD),
        ("InterfaceGuid", GUID),
        ("Alias", wintypes.WCHAR * (MAX_INTERFACE_NAME_LEN + 1)),
        ("Description", wintypes.WCHAR * (MAX_INTERFACE_NAME_LEN + 1)),
        ("PhysicalAddressLength", DWORD),
        ("PhysicalAddress", c_ubyte * MAXLEN_IF_ADDR),
        ("PermanentPhysicalAddress", c_ubyte * MAXLEN_IF_ADDR),
        ("Mtu", DWORD),
        ("Type", DWORD),
        ("TunnelType", DWORD),
        ("MediaType", DWORD),
        ("PhysicalMediumType", DWORD),
        ("AccessType", DWORD),
        ("DirectionType", DWORD),
        ("InterfaceAndOperStatusFlags", c_ubyte),
        ("OperStatus", DWORD),
        ("AdminStatus", DWORD),
        ("MediaConnectState", DWORD),
        ("NetworkGuid", GUID),
        ("ConnectionType", DWORD),
        ("TransmitLinkSpeed", c_ulonglong),
        ("ReceiveLinkSpeed", c_ulonglong),
        ("InOctets", c_ulonglong),
        ("InUcastPkts", c_ulonglong),
        ("InNUcastPkts", c_ulonglong),
        ("InDiscards", c_ulonglong),
        ("InErrors", c_ulonglong),
        ("InUnknownProtos", c_ulonglong),
        ("InUcastOctets", c_ulonglong),
        ("InMulticastOctets", c_ulonglong),
        ("InBroadcastOctets", c_ulonglong),
        ("OutOctets", c_ulonglong),
        ("OutUcastPkts", c_ulonglong),
        ("OutNUcastPkts", c_ulonglong),
        ("OutDiscards", c_ulonglong),
        ("OutErrors", c_ulonglong),
        ("OutUcastOctets", c_ulonglong),
        ("OutMulticastOctets", c_ulonglong),
        ("OutBroadcastOctets", c_ulonglong),
        ("OutQLen", c_ulonglong),
    ]


class MIB_IF_TABLE2(Structure):
    _fields_ = [
        ("NumEntries", DWORD),
        ("Table", MIB_IF_ROW2 * 1),
    ]


# The rows start after NumEntries, aligned like a MIB_IF_ROW2.
TABLE_ROWS_OFFSET = ctypes.sizeof(DWORD) + (-ctypes.sizeof(DWORD)) % ctypes.alignment(MIB_IF_ROW2)


def load_api():
    dll = ctypes.WinDLL("iphlpapi.dll", use_last_error=True)

    get_table = dll.GetExtendedTcpTable
    get_table.argtypes = [c_void_p, POINTER(ULONG), wintypes.BOOL, ULONG, ctypes.c_int, ULONG]
    get_table.restype = ULONG

    stats_args = [c_void_p, ctypes.c_int, c_void_p, ULONG, ULONG, c_void_p, ULONG, ULONG,
                  c_void_p, ULONG, ULONG]
    set_stats = dll.SetPerTcpConnectionEStats
    set_stats.argtypes = stats_args
    set_stats.restype = ULONG
    get_stats = dll.GetPerTcpConnectionEStats
    get_stats.argtypes = stats_args
    get_stats.restype = ULONG

    set_stats6 = dll.SetPerTcp6ConnectionEStats
    set_stats6.argtypes = stats_args
    set_stats6.restype = ULONG
    get_stats6 = dll.GetPerTcp6ConnectionEStats
    get_stats6.argtypes = stats_args
    get_stats6.restype = ULONG

    return get_table, set_stats, get_stats, set_stats6, get_stats6


# The counters of one adapter are listed again for every filter driver bound to
# it ("...-QoS Packet Scheduler-0000"). Those copies carry the flag below and are
# skipped, so no name pattern is needed to find them.
IF_FLAG_FILTER = 0x02
IF_TYPE_LOOPBACK = 24
IF_TYPE_VIRTUAL = 53
IF_TYPE_TUNNEL = 131
IF_TYPE_ETHERNET = 6
IF_TYPE_WIFI = 71  # IEEE 802.11
IF_OPER_STATUS_UP = 1
IF_TYPE_SKIP = (IF_TYPE_LOOPBACK, IF_TYPE_VIRTUAL, IF_TYPE_TUNNEL)
# A VPN tunnel repeats bytes that already crossed the real adapter.
IF_IGNORE = re.compile(
    r"loopback|pseudo|teredo|6to4|ip-https|kernel debug|wan miniport|"
    r"tap-|wiresock|winpkfilter|sing-tun|openvpn|wireguard|wintun|tailscale|"
    r"zerotier|zoogvpn|hyper-v|vmware|virtualbox|vpn|virtual adapter",
    re.IGNORECASE,
)


class IfaceCounters:
    """Byte counters of the real network adapters, added together.

    A VPN moves the default route to its tunnel, and the tunnel counters show
    only the traffic that went through it. The bytes on the real adapters are
    what the internet connection moved, with a VPN on or off, so only those
    rows are counted.
    """

    def __init__(self):
        dll = ctypes.WinDLL("iphlpapi.dll", use_last_error=True)
        self.get_table = dll.GetIfTable2
        self.get_table.argtypes = [POINTER(POINTER(MIB_IF_TABLE2))]
        self.get_table.restype = ULONG
        self.free_table = dll.FreeMibTable
        self.free_table.argtypes = [c_void_p]
        self.free_table.restype = None
        self.prev = {}
        self.speeds = {}
        self.last_sample_at = 0.0
        self.link = {"kind": "none", "in": 0, "out": 0}

    def _rows(self):
        """(luid, index, names, type, tunnel type, flags, bytes in, bytes out,
        status, receive bits/s, transmit bits/s) per row."""
        table = POINTER(MIB_IF_TABLE2)()
        if self.get_table(byref(table)) != NO_ERROR or not table:
            return []
        try:
            count = int(table.contents.NumEntries)
            start = ctypes.addressof(table.contents) + TABLE_ROWS_OFFSET
            rows = ctypes.cast(start, POINTER(MIB_IF_ROW2 * count)).contents
            return [(int(row.InterfaceLuid), row.InterfaceIndex,
                     row.Alias + " " + row.Description,
                     int(row.Type), int(row.TunnelType),
                     int(row.InterfaceAndOperStatusFlags),
                     int(row.InOctets), int(row.OutOctets),
                     int(row.OperStatus), int(row.ReceiveLinkSpeed),
                     int(row.TransmitLinkSpeed)) for row in rows]
        finally:
            self.free_table(table)

    def rows(self):
        found = {}
        best = None
        fallback = None
        for (luid, index, names, if_type, tunnel, flags, in_oct, out_oct,
             oper, rx_speed, tx_speed) in self._rows():
            if flags & IF_FLAG_FILTER:
                continue  # a filter copy of an adapter that is counted already
            if tunnel or if_type in IF_TYPE_SKIP:
                continue  # a VPN, a loopback or another virtual adapter
            if IF_IGNORE.search(names):
                continue
            # A stable adapter id (LUID) is the key: interface indexes can be
            # reused when an adapter is removed and another one appears.
            found[luid] = (in_oct, out_oct)
            self.speeds[luid] = max(0, int(rx_speed), int(tx_speed))
            if oper == IF_OPER_STATUS_UP:
                info = (rx_speed, tx_speed, if_type)
                if if_type in (IF_TYPE_ETHERNET, IF_TYPE_WIFI):
                    # a cable wins over Wi-Fi, then the fastest adapter
                    if (best is None or rx_speed > best[0]
                            or (if_type == IF_TYPE_ETHERNET and best[2] != IF_TYPE_ETHERNET
                                and rx_speed == best[0])):
                        best = info
                elif fallback is None:
                    fallback = info
        self.speeds = {key: value for key, value in self.speeds.items() if key in found}
        pick = best or fallback
        if pick:
            if pick[2] == IF_TYPE_WIFI:
                kind = "wifi"
            elif pick[2] == IF_TYPE_ETHERNET:
                kind = "ethernet"
            else:
                kind = "other"
            self.link = {"kind": kind, "in": pick[0], "out": pick[1]}
        else:
            self.link = {"kind": "none", "in": 0, "out": 0}
        return found

    def sample(self):
        """(bytes in, bytes out, total in, total out) since the last sample."""
        now = time.monotonic()
        rows = self.rows()
        d_in = 0
        d_out = 0
        elapsed = now - self.last_sample_at if self.last_sample_at else 0.0
        if elapsed > 0:
            # A real adapter cannot move more bytes than its link speed in this
            # interval. A larger jump is a counter reset or a broken row: use
            # it as the new baseline and add nothing for that adapter.
            for luid, (cur_in, cur_out) in rows.items():
                old = self.prev.get(luid)
                if old is None:
                    continue  # an adapter that just appeared: its past is not ours
                link_bps = self.speeds.get(luid) or 100_000_000_000
                max_bytes = (link_bps / 8.0) * elapsed * 4.0 + 65536.0
                if cur_in >= old[0]:
                    delta = cur_in - old[0]
                    if delta <= max_bytes:
                        d_in += delta
                if cur_out >= old[1]:
                    delta = cur_out - old[1]
                    if delta <= max_bytes:
                        d_out += delta
        self.prev = rows
        self.last_sample_at = now
        return (d_in, d_out,
                sum(v[0] for v in rows.values()), sum(v[1] for v in rows.values()))


# ---------------- UDP per process (ETW) ----------------

KERNEL_NETWORK_GUID = GUID(0x7DD42A49, 0x5329, 0x4832, (c_ubyte * 8)(
    0x8D, 0xFD, 0x43, 0xD9, 0x79, 0x15, 0x3A, 0x88))
UDP_ETW_SESSION = os.environ.get("NETPULSE_ETW_SESSION", "NetPulse-UDP")
EVENT_TRACE_CONTROL_STOP = 1
EVENT_TRACE_REAL_TIME_MODE = 0x00000100
PROCESS_TRACE_MODE_REAL_TIME = 0x00000100
PROCESS_TRACE_MODE_EVENT_RECORD = 0x10000000
WNODE_FLAG_TRACED_GUID = 0x00020000
EVENT_CONTROL_CODE_ENABLE_PROVIDER = 1
TRACE_LEVEL_VERBOSE = 5
KERNEL_KEYWORDS_IPV4_IPV6 = 0x30  # IPv4 (0x10) and IPv6 (0x20) events
TRACEHANDLE = ctypes.c_ulonglong
INVALID_TRACE = 0xFFFFFFFFFFFFFFFF
_LOOPBACK6 = b"\x00" * 15 + b"\x01"


class _WNODE_HEADER(Structure):
    _fields_ = [
        ("BufferSize", DWORD), ("ProviderId", DWORD),
        ("HistoricalContext", c_ulonglong), ("TimeStamp", ctypes.c_longlong),
        ("Guid", GUID), ("ClientContext", DWORD), ("Flags", DWORD),
    ]


class _EVENT_TRACE_PROPERTIES(Structure):
    _fields_ = [
        ("Wnode", _WNODE_HEADER), ("BufferSize", DWORD),
        ("MinimumBuffers", DWORD), ("MaximumBuffers", DWORD),
        ("MaximumFileSize", DWORD), ("LogFileMode", DWORD),
        ("FlushTimer", DWORD), ("EnableFlags", DWORD), ("AgeLimit", wintypes.LONG),
        ("NumberOfBuffers", DWORD), ("FreeBuffers", DWORD), ("EventsLost", DWORD),
        ("BuffersWritten", DWORD), ("LogBuffersLost", DWORD),
        ("RealTimeBuffersLost", DWORD), ("LoggerThreadId", wintypes.HANDLE),
        ("LogFileNameOffset", DWORD), ("LoggerNameOffset", DWORD),
    ]


class _EVENT_TRACE_HEADER(Structure):
    _fields_ = [
        ("Size", ctypes.c_ushort), ("FieldTypeFlags", ctypes.c_ushort),
        ("Version", DWORD), ("ThreadId", DWORD), ("ProcessId", DWORD),
        ("TimeStamp", ctypes.c_longlong), ("Guid", GUID),
        ("ProcessorTime", c_ulonglong),
    ]


class _EVENT_TRACE(Structure):
    _fields_ = [
        ("Header", _EVENT_TRACE_HEADER), ("InstanceId", DWORD),
        ("ParentInstanceId", DWORD), ("ParentGuid", GUID),
        ("MofData", c_void_p), ("MofLength", DWORD), ("ClientContext", DWORD),
    ]


class _SYSTEMTIME(Structure):
    _fields_ = [
        ("wYear", wintypes.WORD), ("wMonth", wintypes.WORD),
        ("wDayOfWeek", wintypes.WORD), ("wDay", wintypes.WORD),
        ("wHour", wintypes.WORD), ("wMinute", wintypes.WORD),
        ("wSecond", wintypes.WORD), ("wMilliseconds", wintypes.WORD),
    ]


class _TIME_ZONE_INFORMATION(Structure):
    _fields_ = [
        ("Bias", ctypes.c_long), ("StandardName", ctypes.c_wchar * 32),
        ("StandardDate", _SYSTEMTIME), ("StandardBias", ctypes.c_long),
        ("DaylightName", ctypes.c_wchar * 32), ("DaylightDate", _SYSTEMTIME),
        ("DaylightBias", ctypes.c_long),
    ]


class _TRACE_LOGFILE_HEADER(Structure):
    _fields_ = [
        ("BufferSize", DWORD), ("Version", DWORD), ("ProviderVersion", DWORD),
        ("NumberOfProcessors", DWORD), ("EndTime", ctypes.c_longlong),
        ("TimerResolution", DWORD), ("MaximumFileSize", DWORD),
        ("LogFileMode", DWORD), ("BuffersWritten", DWORD),
        ("LogInstanceGuid", GUID), ("LoggerName", c_void_p),
        ("LogFileName", c_void_p), ("TimeZone", _TIME_ZONE_INFORMATION),
        ("BootTime", ctypes.c_longlong), ("PerfFreq", ctypes.c_longlong),
        ("StartTime", ctypes.c_longlong), ("ReservedFlags", DWORD),
        ("BuffersLost", DWORD),
    ]


class _EVENT_TRACE_LOGFILEW(Structure):
    pass


EVENT_RECORD_CALLBACK = ctypes.WINFUNCTYPE(None, c_void_p)

_EVENT_TRACE_LOGFILEW._fields_ = [
    ("LogFileName", ctypes.c_wchar_p), ("LoggerName", ctypes.c_wchar_p),
    ("CurrentTime", ctypes.c_longlong), ("BuffersRead", DWORD),
    ("ProcessTraceMode", DWORD), ("CurrentEvent", _EVENT_TRACE),
    ("LogfileHeader", _TRACE_LOGFILE_HEADER), ("BufferCallback", c_void_p),
    ("BufferSize", DWORD), ("Filled", DWORD), ("EventsLost", DWORD),
    ("EventRecordCallback", c_void_p), ("IsKernelTrace", DWORD),
    ("Context", c_void_p),
]


class _EVENT_DESCRIPTOR(Structure):
    _fields_ = [
        ("Id", ctypes.c_ushort), ("Version", c_ubyte), ("Channel", c_ubyte),
        ("Level", c_ubyte), ("Opcode", c_ubyte), ("Task", ctypes.c_ushort),
        ("Keyword", c_ulonglong),
    ]


class _EVENT_HEADER(Structure):
    _fields_ = [
        ("Size", ctypes.c_ushort), ("HeaderType", ctypes.c_ushort),
        ("Flags", ctypes.c_ushort), ("EventProperty", ctypes.c_ushort),
        ("ThreadId", DWORD), ("ProcessId", DWORD),
        ("TimeStamp", ctypes.c_longlong), ("ProviderId", GUID),
        ("EventDescriptor", _EVENT_DESCRIPTOR), ("ProcessorTime", c_ulonglong),
        ("ActivityId", GUID),
    ]


class _ETW_BUFFER_CONTEXT(Structure):
    _fields_ = [("ProcessorNumber", c_ubyte), ("Alignment", c_ubyte),
                ("LoggerId", ctypes.c_ushort)]


class _EVENT_RECORD(Structure):
    _fields_ = [
        ("EventHeader", _EVENT_HEADER), ("BufferContext", _ETW_BUFFER_CONTEXT),
        ("ExtendedDataCount", ctypes.c_ushort), ("UserDataLength", ctypes.c_ushort),
        ("ExtendedData", c_void_p), ("UserData", c_void_p), ("UserContext", c_void_p),
    ]


class UdpEtw:
    """Per-process UDP bytes from Microsoft-Windows-Kernel-Network.

    Windows has no socket API for UDP byte counters, so the kernel reports
    every UDP send/receive datagram with its process id and payload size to
    an ETW session. Reading that session needs administrator rights. Event ids:
    42/43 UDP IPv4 send/receive, 58/59 UDP IPv6 send/receive; the payload starts
    with UInt32 PID and UInt32 size (payload bytes, the same unit as TCP EStats).
    """

    def __init__(self):
        self.ok = False
        self.reason = ""
        self._lock = threading.Lock()
        self._bytes = {}
        self._handle = 0
        self._trace = 0
        self._callback = None
        self._logfile = None
        self._consumer = None
        if os.name != "nt":
            self.reason = "platform"
            return
        try:
            self._start()
        except Exception as exc:
            self.reason = "error: %r" % (exc,)
            self._stop()

    def _bind(self):
        advapi = ctypes.WinDLL("advapi32", use_last_error=True)
        self._start_trace = advapi.StartTraceW
        self._start_trace.argtypes = [POINTER(TRACEHANDLE), ctypes.c_wchar_p, c_void_p]
        self._start_trace.restype = DWORD
        self._control_trace = advapi.ControlTraceW
        self._control_trace.argtypes = [TRACEHANDLE, ctypes.c_wchar_p, c_void_p, DWORD]
        self._control_trace.restype = DWORD
        self._enable = advapi.EnableTraceEx2
        self._enable.argtypes = [TRACEHANDLE, POINTER(GUID), DWORD, c_ubyte,
                                 c_ulonglong, c_ulonglong, DWORD, c_void_p]
        self._enable.restype = DWORD
        self._open_trace = advapi.OpenTraceW
        self._open_trace.argtypes = [POINTER(_EVENT_TRACE_LOGFILEW)]
        self._open_trace.restype = TRACEHANDLE
        self._process_trace = advapi.ProcessTrace
        self._process_trace.argtypes = [POINTER(TRACEHANDLE), DWORD, c_void_p, c_void_p]
        self._process_trace.restype = DWORD
        self._close_trace = advapi.CloseTrace
        self._close_trace.argtypes = [TRACEHANDLE]
        self._close_trace.restype = DWORD

    @staticmethod
    def _make_props(name):
        size = ctypes.sizeof(_EVENT_TRACE_PROPERTIES) + (len(name) + 1) * 2
        buf = ctypes.create_string_buffer(size)
        props = ctypes.cast(buf, POINTER(_EVENT_TRACE_PROPERTIES)).contents
        props.Wnode.BufferSize = size
        props.Wnode.ClientContext = 1  # QPC timestamps
        props.Wnode.Flags = WNODE_FLAG_TRACED_GUID
        props.LoggerNameOffset = ctypes.sizeof(_EVENT_TRACE_PROPERTIES)
        encoded = (name + "\0").encode("utf-16le")
        ctypes.memmove(ctypes.addressof(buf) + props.LoggerNameOffset, encoded, len(encoded))
        return buf, ctypes.addressof(buf)

    def _on_event(self, record_ptr):
        try:
            rec = ctypes.cast(record_ptr, POINTER(_EVENT_RECORD)).contents
            eid = int(rec.EventHeader.EventDescriptor.Id)
            if eid not in (42, 43, 58, 59):
                return
            length = int(rec.UserDataLength)
            if length < 12:
                return
            data = ctypes.string_at(rec.UserData, length)
            pid, size = struct.unpack_from("<II", data, 0)
            # A UDP datagram is at most 65535 bytes (including the UDP header).
            # A larger value is a malformed event and would look like gigabytes
            # of traffic per packet.
            if pid in (0, 4) or not size or size > 65535:
                return
            send = eid in (42, 58)
            if eid in (58, 59):
                if length < 40:
                    return
                remote = data[8:24] if send else data[24:40]
                if remote == _LOOPBACK6:
                    return
            else:
                if length < 16:
                    return
                remote = data[8:12] if send else data[12:16]
                if not any(remote) or remote[0] == 127:
                    return  # loopback or unspecified: it did not use the internet
            with self._lock:
                item = self._bytes.get(pid)
                if item is None:
                    item = [0, 0]
                    self._bytes[pid] = item
                if send:
                    item[1] += size
                else:
                    item[0] += size
        except Exception:
            pass

    def _start(self):
        self._bind()
        name = UDP_ETW_SESSION
        _keep, ptr = self._make_props(name)
        self._control_trace(0, name, ptr, EVENT_TRACE_CONTROL_STOP)  # stale session
        self._props_buf, ptr = self._make_props(name)
        props = ctypes.cast(ptr, POINTER(_EVENT_TRACE_PROPERTIES)).contents
        props.LogFileMode = EVENT_TRACE_REAL_TIME_MODE
        props.FlushTimer = 1
        props.BufferSize = 64
        props.MinimumBuffers = 4
        props.MaximumBuffers = 16
        handle = TRACEHANDLE()
        rc = self._start_trace(byref(handle), name, ptr)
        if rc != 0:
            # 5 = access denied: the kernel ETW session needs administrator rights
            self.reason = "admin" if rc == 5 else "start-%d" % rc
            return
        self._handle = int(handle.value)
        rc = self._enable(handle, byref(KERNEL_NETWORK_GUID),
                          EVENT_CONTROL_CODE_ENABLE_PROVIDER, TRACE_LEVEL_VERBOSE,
                          KERNEL_KEYWORDS_IPV4_IPV6, 0, 0, None)
        if rc != 0:
            self.reason = "enable-%d" % rc
            self._stop()
            return
        logfile = _EVENT_TRACE_LOGFILEW()
        logfile.LoggerName = name
        logfile.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD
        self._callback = EVENT_RECORD_CALLBACK(self._on_event)
        logfile.EventRecordCallback = ctypes.cast(self._callback, c_void_p)
        self._logfile = logfile
        trace = self._open_trace(byref(logfile))
        if trace in (0, INVALID_TRACE):
            self.reason = "open"
            self._stop()
            return
        self._trace = int(trace)
        self._consumer = threading.Thread(target=self._consume, daemon=True)
        self._consumer.start()
        self.ok = True

    def _consume(self):
        try:
            handle = TRACEHANDLE(self._trace)
            self._process_trace(byref(handle), 1, None, None)
        except Exception:
            pass

    def take(self):
        """{pid: [rx bytes, tx bytes]} since the last call; the counters reset."""
        with self._lock:
            data = self._bytes
            self._bytes = {}
        return data

    def _stop(self):
        if self._handle:
            try:
                _keep, ptr = self._make_props(UDP_ETW_SESSION)
                self._control_trace(TRACEHANDLE(self._handle), UDP_ETW_SESSION, ptr,
                                    EVENT_TRACE_CONTROL_STOP)
            except Exception:
                pass
            self._handle = 0
        if self._consumer is not None:
            self._consumer.join(1.0)
            self._consumer = None
        if self._trace:
            try:
                self._close_trace(TRACEHANDLE(self._trace))
            except Exception:
                pass
            self._trace = 0
        self.ok = False

    def stop(self):
        self._stop()
        self._callback = None
        self._logfile = None


_LOCAL_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_RTT_RE = re.compile(r"(?:time|زمان)\s*[=<]\s*(\d+(?:[.,]\d+)?)\s*ms", re.IGNORECASE)


def ping_once(host, timeout_ms=PING_TIMEOUT_MS):
    """Round-trip time to host in milliseconds, or None when no reply came back."""
    try:
        completed = subprocess.run(
            ["ping", "-n", "1", "-w", str(timeout_ms), host],
            capture_output=True,
            timeout=(timeout_ms / 1000.0) + 2,
            creationflags=CREATE_NO_WINDOW,
        )
    except Exception:
        return None
    raw = completed.stdout or b""
    text = raw.decode("utf-8", "ignore")
    if not re.search(r"\d", text):
        try:
            text = raw.decode("oem", "ignore")
        except Exception:
            pass
    text = text.translate(_LOCAL_DIGITS).replace(",", ".")
    match = _RTT_RE.search(text)
    if match:
        try:
            return float(match.group(1))
        except ValueError:
            return None
    if completed.returncode == 0 and "ttl" in text.lower():
        return 1.0
    return None


class PingProbe(threading.Thread):
    """Pings once per interval in the background, so a slow reply never delays a tick."""

    def __init__(self, host, interval=1.0):
        super().__init__(daemon=True)
        self.interval = interval
        self._lock = threading.Lock()
        self._host = host
        self._value = (None, 0.0)

    def set_host(self, host):
        """A new server starts a new line: the old answers are not its answers."""
        with self._lock:
            self._host = host
            self._value = (None, 0.0)

    def host(self):
        with self._lock:
            return self._host

    def run(self):
        while True:
            started = time.time()
            host = self.host()
            ms = ping_once(host)
            with self._lock:
                if host == self._host:
                    self._value = (ms, time.time())
            time.sleep(max(0.05, self.interval - (time.time() - started)))

    def latest(self):
        with self._lock:
            return self._value


def _safe_exe(proc):
    try:
        return proc.exe() or ""
    except Exception:
        return ""


_USER32 = {}


def _user32():
    if "api" not in _USER32:
        api = ctypes.WinDLL("user32", use_last_error=True)
        api.IsWindowVisible.argtypes = [wintypes.HWND]
        api.IsWindowVisible.restype = wintypes.BOOL
        api.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        api.GetWindowTextLengthW.restype = ctypes.c_int
        api.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        api.GetWindowLongW.restype = ctypes.c_long
        api.GetWindowThreadProcessId.argtypes = [wintypes.HWND, POINTER(DWORD)]
        api.GetWindowThreadProcessId.restype = DWORD
        _USER32["api"] = api
    return _USER32["api"]


def visible_window_pids():
    """PIDs that own a visible window with a title (a real desktop app)."""
    api = _user32()
    pids = set()

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _lparam):
        try:
            if not api.IsWindowVisible(hwnd):
                return True
            if api.GetWindowTextLengthW(hwnd) == 0:
                return True
            if api.GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW:
                return True
            pid = DWORD()
            api.GetWindowThreadProcessId(hwnd, byref(pid))
            if pid.value:
                pids.add(pid.value)
        except Exception:
            pass
        return True

    try:
        api.EnumWindows(visit, 0)
    except Exception:
        pass
    return pids


class Collector:
    def __init__(self):
        (self.get_table, self.set_stats, self.get_stats,
         self.set_stats6, self.get_stats6) = load_api()
        self.prev = {}
        self.proc_cache = {}
        self.windowed = set()
        self.background_cache = {}
        self.ifaces = IfaceCounters()
        self.udp = UdpEtw()
        self.ticks = 0
        self.last_rtt = None
        self.ping_host = os.environ.get("NETWATCH_PING_HOST", "1.1.1.1")
        self.probe = PingProbe(self.ping_host, interval=1.0)
        self.probe.start()

    def set_ping_host(self, host):
        """Ping another server; the app sends this when the user picks one."""
        host = host.strip()
        if not host or host == self.ping_host:
            return
        self.ping_host = host
        self.last_rtt = None
        self.probe.set_host(host)

    def is_background(self, pid):
        """True when the process has no window and no windowed parent."""
        if pid in self.background_cache:
            return self.background_cache[pid]
        result = True
        if pid in self.windowed:
            result = False
        elif psutil is not None:
            try:
                proc = psutil.Process(pid)
                for _ in range(3):
                    proc = proc.parent()
                    if proc is None:
                        break
                    if proc.pid in self.windowed:
                        result = False
                        break
            except Exception:
                pass
        self.background_cache[pid] = result
        return result

    def tcp_rows(self, family, row_type):
        size = ULONG(0)
        rc = self.get_table(None, byref(size), False, family, TCP_TABLE_OWNER_PID_ALL, 0)
        if rc not in (NO_ERROR, ERROR_INSUFFICIENT_BUFFER):
            return []
        buf = ctypes.create_string_buffer(max(size.value, 4))
        rc = self.get_table(buf, byref(size), False, family, TCP_TABLE_OWNER_PID_ALL, 0)
        if rc != NO_ERROR:
            return []
        count = ULONG.from_buffer(buf, 0).value
        if not count:
            return []
        rows = (row_type * count).from_buffer(buf, 4)
        return rows

    def conn_stats(self, mib, setter, getter):
        rw = (c_ubyte * 1)(1)
        setter(byref(mib), TCP_ESTATS_TYPE_DATA, rw, 0, 1, None, 0, 0, None, 0, 0)
        rod = ctypes.create_string_buffer(ROD_SIZE)
        rc = getter(byref(mib), TCP_ESTATS_TYPE_DATA, None, 0, 0, None, 0, 0, rod, 0, ROD_SIZE)
        if rc != NO_ERROR:
            return None
        # TCP_ESTATS_DATA_ROD_v0: DataBytesOut at 0, DataBytesIn at 8.
        # Offset 16 is DataSegsOut (a segment count), not bytes.
        tx = c_ulonglong.from_buffer(rod, 0).value
        rx = c_ulonglong.from_buffer(rod, 8).value
        return rx, tx

    def proc_info(self, pid):
        cached = self.proc_cache.get(pid)
        if psutil is None:
            return cached or {"name": "PID %d" % pid, "exe": "", "started": 0.0}
        try:
            proc = psutil.Process(pid)
            started = proc.create_time()
            if cached is not None and cached["started"] == started:
                return cached
            info = {"name": proc.name(), "exe": _safe_exe(proc), "started": started}
        except Exception:
            return cached or {"name": "PID %d" % pid, "exe": "", "started": 0.0}
        self.proc_cache[pid] = info
        return info

    def tick(self):
        self.windowed = visible_window_pids()
        self.background_cache = {}
        found = {}
        tables = (
            (AF_INET, MIB_TCPROW_OWNER_PID, False),
            (AF_INET6, MIB_TCP6ROW_OWNER_PID, True),
        )
        for family, row_type, is_v6 in tables:
            for row in self.tcp_rows(family, row_type):
                pid = row.dwOwningPid
                if pid in (0, 4):
                    continue
                if row.dwState == TCP_STATE_LISTEN:
                    continue
                # a connection to this computer itself (a local VPN proxy, for
                # example) did not cross the internet adapter; counting it
                # would double the traffic and make it larger than the link
                if is_v6:
                    remote_v6 = bytes(row.ucRemoteAddr)
                    if remote_v6 == _LOOPBACK6 or (remote_v6[:12] == b"\x00" * 10 + b"\xff\xff" and remote_v6[12] == 127):
                        continue
                elif (row.dwRemoteAddr & 0xFF) == 127 or row.dwRemoteAddr == 0:
                    continue
                # The process start time is part of the connection key. When
                # Windows reuses a PID, the new process never inherits the old
                # connection counters.
                started = self.proc_info(pid)["started"]
                if is_v6:
                    key = ("6", pid, started, bytes(row.ucLocalAddr), row.dwLocalPort,
                           bytes(row.ucRemoteAddr), row.dwRemotePort)
                    mib = MIB_TCP6ROW(row.ucLocalAddr, row.dwLocalScopeId, row.dwLocalPort,
                                      row.ucRemoteAddr, row.dwRemoteScopeId, row.dwRemotePort)
                    stats = self.conn_stats(mib, self.set_stats6, self.get_stats6)
                else:
                    key = ("4", pid, started, row.dwLocalAddr, row.dwLocalPort,
                           row.dwRemoteAddr, row.dwRemotePort)
                    mib = MIB_TCPROW(row.dwState, row.dwLocalAddr, row.dwLocalPort,
                                     row.dwRemoteAddr, row.dwRemotePort)
                    stats = self.conn_stats(mib, self.set_stats, self.get_stats)
                if stats is None:
                    continue
                found[key] = (pid, started, stats[0], stats[1])

        apps = {}
        for key, (pid, started, rx, tx) in found.items():
            # A connection we see for the first time gets a baseline only: bytes
            # that moved before we started watching are not ours to report.
            if key in self.prev:
                prev_rx, prev_tx = self.prev[key]
                d_rx = rx - prev_rx if rx >= prev_rx else 0
                d_tx = tx - prev_tx if tx >= prev_tx else 0
            else:
                d_rx = 0
                d_tx = 0
            app_key = (pid, started)
            item = apps.setdefault(app_key, {"rx": 0, "tx": 0, "urx": 0, "utx": 0,
                                             "rxTotal": 0, "txTotal": 0, "conns": 0})
            item["rx"] += d_rx
            item["tx"] += d_tx
            item["rxTotal"] += d_rx
            item["txTotal"] += d_tx
            item["conns"] += 1
        self.prev = {key: (val[2], val[3]) for key, val in found.items()}

        # UDP datagrams from the ETW session, added to the same programs
        if self.udp.ok:
            for pid, (urx, utx) in self.udp.take().items():
                if pid in (0, 4):
                    continue
                started = self.proc_info(pid)["started"]
                app_key = (pid, started)
                item = apps.setdefault(app_key, {"rx": 0, "tx": 0, "urx": 0, "utx": 0,
                                                 "rxTotal": 0, "txTotal": 0, "conns": 0})
                item["urx"] += urx
                item["utx"] += utx
                item["rxTotal"] += urx
                item["txTotal"] += utx
        else:
            self.udp.take()  # keep nothing stale if the session ended

        live_pids = {pid for pid, _started in apps}
        for pid in list(self.proc_cache):
            if pid not in live_pids and psutil is not None and not psutil.pid_exists(pid):
                self.proc_cache.pop(pid, None)

        self.ticks += 1
        d_in, d_out, total_in, total_out = self.ifaces.sample()
        net = {"in": d_in, "out": d_out, "inTotal": total_in, "outTotal": total_out,
               "link": dict(self.ifaces.link)}

        ping_ms, ping_seen = self.probe.latest()
        jitter = 0.0
        if ping_ms is not None and self.last_rtt is not None:
            jitter = abs(ping_ms - self.last_rtt)
        self.last_rtt = ping_ms
        # before the first probe answer there is no sample: do not count it as a loss
        ping = {"host": self.ping_host, "ms": ping_ms, "jitter": round(jitter, 1), "at": ping_seen} if ping_seen else None

        app_rows = []
        for (pid, started), item in apps.items():
            info = self.proc_info(pid)
            # The cached metadata can change if the PID was reused; the row
            # carries the start time of the process it belongs to.
            if info["started"] != started:
                continue
            app_rows.append({
                "pid": pid,
                "name": info["name"],
                "exe": info["exe"],
                "started": started,
                "rx": item["rx"],
                "tx": item["tx"],
                "urx": item["urx"],
                "utx": item["utx"],
                "rxTotal": item["rxTotal"],
                "txTotal": item["txTotal"],
                "conns": item["conns"],
                "background": self.is_background(pid),
            })

        udp_info = {"ok": self.udp.ok, "reason": self.udp.reason}
        return {"net": net, "ping": ping, "apps": app_rows, "udp": udp_info}

    def close(self):
        try:
            self.udp.stop()
        except Exception:
            pass


def watch_parent(collector):
    """Read commands from the app, and exit when its stdin pipe closes."""
    try:
        while True:
            line = sys.stdin.readline()
            if not line:
                break
            text = line.strip()
            if not text:
                continue
            try:
                msg = json.loads(text)
            except Exception:
                continue
            if isinstance(msg, dict) and msg.get("cmd") == "quit":
                try:
                    collector.close()
                except Exception:
                    pass
                os._exit(0)
            if isinstance(msg, dict) and msg.get("cmd") == "ping" and msg.get("host"):
                try:
                    collector.set_ping_host(str(msg["host"]))
                except Exception:
                    pass
    except Exception:
        pass
    # the app closed the pipe (it is exiting): stop the ETW session first
    try:
        collector.close()
    except Exception:
        pass
    os._exit(0)


def main():
    parser = argparse.ArgumentParser(description="NetWatch per-process traffic collector")
    parser.add_argument("--interval", type=float, default=1.0, help="sampling interval in seconds")
    parser.add_argument("--watch-stdin", action="store_true",
                        help="exit when stdin closes, so no orphan process stays behind")
    args = parser.parse_args()

    interval = max(0.25, args.interval)
    try:
        collector = Collector()
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"type": "error", "message": repr(exc)}), flush=True)
        return 1

    if args.watch_stdin:
        threading.Thread(target=watch_parent, args=(collector,), daemon=True).start()
    try:
        while True:
            started = time.time()
            try:
                payload = collector.tick()
            except Exception as exc:
                traceback.print_exc(file=sys.stderr)
                print(json.dumps({"type": "error", "message": repr(exc)}), flush=True)
            else:
                payload["type"] = "tick"
                payload["t"] = started
                payload["interval"] = interval
                print(json.dumps(payload), flush=True)
            time.sleep(max(0.05, interval - (time.time() - started)))
    except KeyboardInterrupt:
        pass
    finally:
        collector.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
