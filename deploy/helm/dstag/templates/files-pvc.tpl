{{- if and .Values.server.enabled .Values.server.files.persistence.enabled (not .Values.server.files.persistence.existingClaim) }}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ include "dstag.filesClaimName" . }}
  labels:
    {{- include "dstag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-server
    app.kubernetes.io/component: server
spec:
  accessModes:
    {{- toYaml .Values.server.files.persistence.accessModes | nindent 4 }}
  resources:
    requests:
      storage: {{ .Values.server.files.persistence.size }}
  {{- with .Values.server.files.persistence.storageClass }}
  storageClassName: {{ . }}
  {{- end }}
{{- end }}
