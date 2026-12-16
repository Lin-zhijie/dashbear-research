# 仅在 SYSTEM / 已提升安装进程内加载；显式启用恢复权限，避免普通管理员被自身 Deny ACE 阻止卸载。
if (-not ('DashBearAclNative' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class DashBearAclNative {
  [StructLayout(LayoutKind.Sequential)] struct Luid { public uint Low; public int High; }
  [StructLayout(LayoutKind.Sequential)] struct Privileges { public uint Count; public Luid Luid; public uint Attributes; }
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool LookupPrivilegeValue(string system, string name, out Luid luid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr token, bool disable, ref Privileges privileges, uint length, IntPtr previous, IntPtr returned);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetSecurityDescriptorOwner(IntPtr descriptor, out IntPtr owner, out bool defaulted);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode)] static extern uint SetNamedSecurityInfo(string name, int type, uint information, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  public static void EnableRestore() {
    IntPtr token;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) throw new Win32Exception();
    try {
      Luid luid;
      if (!LookupPrivilegeValue(null, "SeRestorePrivilege", out luid)) throw new Win32Exception();
      var privileges = new Privileges { Count=1, Luid=luid, Attributes=2 };
      if (!AdjustTokenPrivileges(token, false, ref privileges, 0, IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
      int error = Marshal.GetLastWin32Error();
      if (error != 0) throw new Win32Exception(error);
    } finally { CloseHandle(token); }
  }
  public static void Apply(string path, byte[] descriptor, bool protect) {
    var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    try {
      IntPtr owner, dacl; bool unused, present;
      if (!GetSecurityDescriptorOwner(pinned.AddrOfPinnedObject(), out owner, out unused) ||
          !GetSecurityDescriptorDacl(pinned.AddrOfPinnedObject(), out present, out dacl, out unused) || !present || dacl == IntPtr.Zero)
        throw new Win32Exception("Invalid security descriptor");
      uint result = SetNamedSecurityInfo(path, 1, 5u | (protect ? 0x80000000u : 0x20000000u), owner, IntPtr.Zero, dacl, IntPtr.Zero);
      if (result != 0) throw new Win32Exception((int)result);
    } finally { pinned.Free(); }
  }
}
'@
}
[DashBearAclNative]::EnableRestore()
function Set-DashBearAcl([string]$Target, [System.Security.AccessControl.FileSystemSecurity]$Acl) {
  [DashBearAclNative]::Apply($Target, $Acl.GetSecurityDescriptorBinaryForm(), $Acl.AreAccessRulesProtected)
}
