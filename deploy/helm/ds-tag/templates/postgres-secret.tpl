{{- if and .Values.postgresql.enabled (not .Values.postgresql.auth.existingSecret) }}
{{- if not .Values.postgresql.auth.password }}
{{- fail "postgresql.auth.password is required when postgresql is enabled and postgresql.auth.existingSecret is not set. Supply it via a local values file or --set; do not commit real passwords." }}
{{- end }}
apiVersion: v1
kind: Secret
metadata:
  name: {{ include "ds-tag.postgresSecretName" . }}
  labels:
    {{- include "ds-tag.labels" . | nindent 4 }}
    app.kubernetes.io/component: postgres
type: Opaque
stringData:
  {{ .Values.postgresql.auth.passwordKey }}: {{ .Values.postgresql.auth.password | quote }}
{{- end }}
