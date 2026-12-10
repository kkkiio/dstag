{{- if .Values.server.enabled }}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "ds-tag.serverName" . }}
  labels:
    {{- include "ds-tag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "ds-tag.name" . }}-server
    app.kubernetes.io/component: server
spec:
  type: {{ .Values.server.service.type }}
  ports:
    - name: http
      port: {{ .Values.server.service.port }}
      targetPort: http
  selector:
    {{- include "ds-tag.selectorLabels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "ds-tag.name" . }}-server
    app.kubernetes.io/component: server
{{- end }}
