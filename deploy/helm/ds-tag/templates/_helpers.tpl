{{- define "ds-tag.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "ds-tag.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "ds-tag.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "ds-tag.labels" -}}
helm.sh/chart: {{ include "ds-tag.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}

{{- define "ds-tag.selectorLabels" -}}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "ds-tag.image" -}}
{{- $reg := .registry | default .global.imageRegistry -}}
{{- $tag := .tag | default .defaultTag -}}
{{- if $reg }}{{ $reg }}/{{ end }}{{ .repository }}{{ if .digest }}@{{ .digest }}{{ else }}:{{ $tag }}{{ end }}
{{- end }}

{{- define "ds-tag.defaultTag" -}}
{{- .Values.imageTag | default .Chart.AppVersion }}
{{- end }}

{{- define "ds-tag.serverImage" -}}
{{ include "ds-tag.image" (dict "repository" .Values.server.image.repository "tag" (.Values.server.image.tag | default (include "ds-tag.defaultTag" .)) "digest" .Values.server.image.digest "registry" .Values.server.image.registry "global" .Values.global) }}
{{- end }}

{{- define "ds-tag.webImage" -}}
{{ include "ds-tag.image" (dict "repository" .Values.web.image.repository "tag" (.Values.web.image.tag | default (include "ds-tag.defaultTag" .)) "digest" .Values.web.image.digest "registry" .Values.web.image.registry "global" .Values.global) }}
{{- end }}

{{- define "ds-tag.postgresImage" -}}
{{ include "ds-tag.image" (dict "repository" .Values.postgresql.image.repository "tag" .Values.postgresql.image.tag "digest" .Values.postgresql.image.digest "registry" .Values.postgresql.image.registry "global" (dict "imageRegistry" "")) }}
{{- end }}

{{- define "ds-tag.serverName" -}}
{{- printf "%s-server" (include "ds-tag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "ds-tag.webName" -}}
{{- printf "%s-web" (include "ds-tag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "ds-tag.postgresName" -}}
{{- printf "%s-postgres" (include "ds-tag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "ds-tag.apiUpstream" -}}
{{- .Values.web.apiUpstream | default (printf "http://%s:%v" (include "ds-tag.serverName" .) .Values.server.service.port) }}
{{- end }}

{{- define "ds-tag.appSecretName" -}}
{{- if .Values.server.secrets.existingSecret }}
{{- .Values.server.secrets.existingSecret }}
{{- else }}
{{- printf "%s-app" (include "ds-tag.fullname" .) }}
{{- end }}
{{- end }}

{{- define "ds-tag.postgresSecretName" -}}
{{- if .Values.postgresql.auth.existingSecret }}
{{- .Values.postgresql.auth.existingSecret }}
{{- else }}
{{- printf "%s-postgres" (include "ds-tag.fullname" .) }}
{{- end }}
{{- end }}

{{- define "ds-tag.journalClaimName" -}}
{{- if .Values.server.persistence.existingClaim }}
{{- .Values.server.persistence.existingClaim }}
{{- else }}
{{- printf "%s-journals" (include "ds-tag.serverName" .) }}
{{- end }}
{{- end }}

{{- define "ds-tag.imagePullSecrets" -}}
{{- if .Values.global.imagePullSecrets }}
imagePullSecrets:
{{- range .Values.global.imagePullSecrets }}
  - name: {{ . }}
{{- end }}
{{- end }}
{{- end }}
