# The bench's reading of what processes did, from macOS's proc_pid_rusage (RUSAGE_INFO_V6, no privileges for one's
# own processes: what `/usr/bin/time -l` prints): per pid, the CPU time (user + system), the part of it on the
# performance cores, the instructions retired and the cycles. Instructions do not depend on which core ran the code nor
# on its clock, so the work a view costs reads the same from window to window, where CPU time moves with the core
# (lib/cpu.ts `processTreesUsage`, bench:ab). And the most memory the process has held in its life (its peak physical
# footprint, what Activity Monitor calls Memory): a fresh server's peak under a window's load. Prints one JSON object:
# pid -> counts; a pid it cannot read is left out.
#
#   python3 rusage.py <pid>...
import ctypes
import json
import sys

U = ctypes.c_uint64
NAMES = (
    'user_time system_time pkg_idle_wkups interrupt_wkups pageins wired_size resident_size phys_footprint '
    'proc_start_abstime proc_exit_abstime child_user_time child_system_time child_pkg_idle_wkups '
    'child_interrupt_wkups child_pageins child_elapsed_abstime diskio_bytesread diskio_byteswritten '
    'cpu_time_qos_default cpu_time_qos_maintenance cpu_time_qos_background cpu_time_qos_utility '
    'cpu_time_qos_legacy cpu_time_qos_user_initiated cpu_time_qos_user_interactive billed_system_time '
    'serviced_system_time logical_writes lifetime_max_phys_footprint instructions cycles billed_energy '
    'serviced_energy interval_max_phys_footprint runnable_time flags user_ptime system_ptime pinstructions '
    'pcycles energy_nj penergy_nj'
).split()


class Info(ctypes.Structure):
    _fields_ = [('uuid', ctypes.c_uint8 * 16)] + [(name, U) for name in NAMES] + [('reserved', U * 14)]


class Timebase(ctypes.Structure):
    _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]


RUSAGE_INFO_V6 = 6
lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
timebase = Timebase()
lib.mach_timebase_info(ctypes.byref(timebase))


def ns(ticks):
    """The times are in mach absolute time units"""
    return ticks * timebase.numer // timebase.denom


out = {}
for pid in map(int, sys.argv[1:]):
    info = Info()
    if lib.proc_pid_rusage(pid, RUSAGE_INFO_V6, ctypes.byref(info)) != 0:
        continue
    out[pid] = {
        'cpuNs': ns(info.user_time + info.system_time),
        'pCpuNs': ns(info.user_ptime + info.system_ptime),
        'instructions': info.instructions,
        'cycles': info.cycles,
        'peakBytes': info.lifetime_max_phys_footprint,
    }
print(json.dumps(out))
