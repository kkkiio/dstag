{{- if .Values.dschat.enabled }}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "dstag.dschatName" . }}
  labels:
    {{- include "dstag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-dschat
    app.kubernetes.io/component: dschat
spec:
  type: {{ .Values.dschat.service.type }}
  ports:
    - name: http
      port: {{ .Values.dschat.service.port }}
      targetPort: http
  selector:
    {{- include "dstag.selectorLabels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-dschat
    app.kubernetes.io/component: dschat
{{- end }}
