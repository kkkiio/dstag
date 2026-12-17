{{- define "dstag.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.fullname" -}}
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

{{- define "dstag.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.labels" -}}
helm.sh/chart: {{ include "dstag.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}

{{- define "dstag.selectorLabels" -}}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "dstag.image" -}}
{{- $reg := .registry | default .global.imageRegistry -}}
{{- $tag := .tag | default .defaultTag -}}
{{- if $reg }}{{ $reg }}/{{ end }}{{ .repository }}{{ if .digest }}@{{ .digest }}{{ else }}:{{ $tag }}{{ end }}
{{- end }}

{{- define "dstag.defaultTag" -}}
{{- .Values.imageTag | default .Chart.AppVersion }}
{{- end }}

{{- define "dstag.serverImage" -}}
{{ include "dstag.image" (dict "repository" .Values.server.image.repository "tag" (.Values.server.image.tag | default (include "dstag.defaultTag" .)) "digest" .Values.server.image.digest "registry" .Values.server.image.registry "global" .Values.global) }}
{{- end }}

{{- define "dstag.dschatImage" -}}
{{ include "dstag.image" (dict "repository" .Values.dschat.image.repository "tag" (.Values.dschat.image.tag | default (include "dstag.defaultTag" .)) "digest" .Values.dschat.image.digest "registry" .Values.dschat.image.registry "global" .Values.global) }}
{{- end }}

{{- define "dstag.postgresImage" -}}
{{ include "dstag.image" (dict "repository" .Values.postgresql.image.repository "tag" .Values.postgresql.image.tag "digest" .Values.postgresql.image.digest "registry" .Values.postgresql.image.registry "global" (dict "imageRegistry" "")) }}
{{- end }}

{{- define "dstag.serverName" -}}
{{- printf "%s-server" (include "dstag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.filesClaimName" -}}
{{- printf "%s-files" (include "dstag.serverName" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.dschatName" -}}
{{- printf "%s-dschat" (include "dstag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.postgresName" -}}
{{- printf "%s-postgres" (include "dstag.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "dstag.apiUpstream" -}}
{{- .Values.dschat.apiUpstream | default (printf "http://%s:%v" (include "dstag.serverName" .) .Values.server.service.port) }}
{{- end }}

{{- define "dstag.appSecretName" -}}
{{- if .Values.server.secrets.existingSecret }}
{{- .Values.server.secrets.existingSecret }}
{{- else }}
{{- printf "%s-app" (include "dstag.fullname" .) }}
{{- end }}
{{- end }}

{{- define "dstag.postgresSecretName" -}}
{{- if .Values.postgresql.auth.existingSecret }}
{{- .Values.postgresql.auth.existingSecret }}
{{- else }}
{{- printf "%s-postgres" (include "dstag.fullname" .) }}
{{- end }}
{{- end }}

{{- define "dstag.databaseEnv" -}}
{{- if .Values.externalDatabase.existingSecret }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.externalDatabase.existingSecret }}
      key: {{ .Values.externalDatabase.secretKey }}
{{- else if .Values.externalDatabase.url }}
- name: DATABASE_URL
  value: {{ .Values.externalDatabase.url | quote }}
{{- else if .Values.postgresql.enabled }}
- name: POSTGRES_USER
  value: {{ .Values.postgresql.auth.username | quote }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "dstag.postgresSecretName" . }}
      key: {{ .Values.postgresql.auth.passwordKey }}
- name: DATABASE_URL
  value: postgres://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@{{ include "dstag.postgresName" . }}:{{ .Values.postgresql.service.port }}/{{ .Values.postgresql.auth.database }}?sslmode=disable
{{- else }}
{{- fail "Configure externalDatabase.existingSecret or externalDatabase.url when postgresql is disabled" }}
{{- end }}
{{- end }}

{{- define "dstag.imagePullSecrets" -}}
{{- if .Values.global.imagePullSecrets }}
imagePullSecrets:
{{- range .Values.global.imagePullSecrets }}
  - name: {{ . }}
{{- end }}
{{- end }}
{{- end }}
