param([Parameter(Mandatory=$true)][string]$Name)
$ErrorActionPreference='Stop'
if($Name -cnotmatch '^autopreso-local-[a-f0-9]{32}$'){throw 'Invalid local control directory name'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$base=[IO.Path]::GetTempPath()
$target=[IO.Path]::Combine($base,$Name)
if([IO.Directory]::Exists($target) -or [IO.File]::Exists($target)){throw 'Local control directory exists'}
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true,$false)
$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
$acl.AddAccessRule($rule)
[IO.FileSystemAclExtensions]::CreateDirectory($acl,$target) | Out-Null
$actual=Get-Acl -LiteralPath $target
$rules=@($actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
if(-not $actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].IsInherited){throw 'Local control directory ACL not isolated'}
[Console]::WriteLine($target)
