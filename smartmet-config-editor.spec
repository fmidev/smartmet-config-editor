%define SPECNAME smartmet-config-editor
Summary: smack, the SmartMet Server configuration checker and editor
Name: %{SPECNAME}
Version: 26.12.4
Release: 1%{?dist}.fmi
License: MIT
Group: SmartMet/Tools
URL: https://github.com/fmidev/smartmet-config-editor
Source0: %{name}.tar.gz
BuildRoot: %{_tmppath}/%{name}-%{version}-%{release}-root-%(%{__id_u} -n)
BuildArch: noarch

# EL8/EL9: dnf module enable nodejs:22 (EL10 has Node.js 22 by default); EL's nodejs has epoch 1
BuildRequires: nodejs >= 1:22
#TestRequires: nodejs >= 1:22
#TestRequires: /usr/bin/npm
#TestRequires: make
#TestRequires: curl
#TestRequires: git
BuildRequires: /usr/bin/npm
BuildRequires: make
BuildRequires: rpm-build
Requires: nodejs >= 1:22
# the editor's Git view
Recommends: git

%description
smack checks SmartMet Server cluster configurations (backend.conf, frontend.conf and every
engine, plugin and tool configuration they lead to) against the module schemas installed in
/usr/share/smartmet/config-schema; smack edit starts the configuration editor in the browser.
The checker, the editor server, their libraries and the UI are bundled, so no node_modules is
installed; it runs with the system Node.js.

%prep
%setup -q -n %{SPECNAME}

%build
npm ci --offline --cache ./npm-cache --ignore-scripts --no-audit --no-fund
make bundle

%check
node build/rpm/smack.mjs --help | grep -q 'Usage: smack'
node build/rpm/smack.mjs edit --help | grep -q 'Usage: smack edit'

%install
rm -rf $RPM_BUILD_ROOT
mkdir -p $RPM_BUILD_ROOT%{_datadir}/%{SPECNAME} $RPM_BUILD_ROOT%{_bindir} $RPM_BUILD_ROOT%{_datadir}/smartmet/config-schema
cp -a build/rpm/. $RPM_BUILD_ROOT%{_datadir}/%{SPECNAME}/
# a wrapper, not a #! line: EL's brp-mangle-shebangs would rewrite "#!/usr/bin/env node"
cat > $RPM_BUILD_ROOT%{_bindir}/smack <<'EOF2'
#!/bin/sh
exec /usr/bin/node %{_datadir}/%{SPECNAME}/smack.mjs "$@"
EOF2

%clean
rm -rf $RPM_BUILD_ROOT

%files
%defattr(0644,root,root,0755)
%attr(0755,root,root) %{_bindir}/smack
%{_datadir}/%{SPECNAME}
# the module RPMs install their schemas here; smack reads them by default
%dir %{_datadir}/smartmet/config-schema

%changelog
* Fri Dec 04 2026 Mika Heiskanen <mika.heiskanen@fmi.fi> - 26.12.4-1.fmi
- First RPM: smack (smack edit for the editor) bundled into one ESM file with the UI beside it,
  run with the system Node.js 22
