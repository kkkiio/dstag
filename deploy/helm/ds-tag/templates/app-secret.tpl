{{- if and .Values.server.secrets.create (not .Values.server.secrets.existingSecret) }}
{{- if not .Values.server.secrets.stringData }}
{{- fail "server.secrets.create is true but server.secrets.stringData is empty. Supply keys via a local values file or --set; do not commit real secrets." }}
{{- end }}
apiVersion: v1
kind: Secret
metadata:
  name: {{ include "ds-tag.appSecretName" . }}
  labels:
    {{- include "ds-tag.labels" . | nindent 4 }}
    app.kubernetes.io/component: server
type: Opaque
stringData:
  {{- toYaml .Values.server.secrets.stringData | nindent 2 }}
{{- end }}
